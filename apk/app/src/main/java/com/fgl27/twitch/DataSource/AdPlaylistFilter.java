/*
 * Copyright (c) 2017–present Felipe de Leon <fglfgl27@gmail.com>
 *
 * This file is part of SmartTwitchTV <https://github.com/fgl27/SmartTwitchTV>
 *
 * SmartTwitchTV is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * SmartTwitchTV is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with SmartTwitchTV.  If not, see <https://github.com/fgl27/SmartTwitchTV/blob/master/LICENSE>.
 *
 */

package com.fgl27.twitch.DataSource;

import android.net.Uri;
import android.util.Log;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

import com.google.common.io.ByteStreams;

/**
 * Removes server side ad insertion (SSAI) entries from Twitch live media playlists before the
 * player parses them. Twitch stitches ads directly into the *.ttvnw.net media playlists; the
 * playlist is filtered on every refresh so the player only ever sees the stream's own segments,
 * resuming at the live edge once the ad window is over. The window is fenced either by the
 * SSAI DATERANGE pair (twitch-stitched-ad / X-TV-TWITCH-STREAM-SOURCE="live") or by the
 * SCTE-35 brackets (#EXT-X-SCTE35-OUT/-IN and #EXT-X-CUE-OUT/-IN, the latter emitted by some
 * edge nodes without any DATERANGE), and both fencing styles are handled.
 *
 * When the whole playlist window turns into ad content the filter freezes the picture instead:
 * it serves a playlist that repeats the last live segment seen for that stream, so the player
 * shows a frozen frame (and keeps buffering nothing new) until Twitch serves live content again.
 * Only a window that is all ads from the very first fetch (a preroll on a brand new session,
 * with no live segment ever seen) still fails open and plays the ad, because an empty playlist
 * would end playback with a PlaylistStuckException.
 *
 * While a break holds the live edge no live segment arrives, so the stripped window would stay
 * the same from refresh to refresh and the player would report its playlist stuck, resetting a
 * player that may still have plenty of stream buffered. The window slides on its own instead
 * (see slideWindow), which lets a player far enough behind the live edge ride the break out.
 *
 * The dates of a break's marker and of the window tell how much of the break is left, for the
 * hold label (see getAdBreakRemainingMs).
 *
 * The numbers of the segments are the player's own (see Numbering): Twitch numbers the ads like
 * segments, so live coming back behind them does not follow the live ahead on Twitch's numbers,
 * and a window keeping them starts ahead of what the player loaded. New live is numbered on from
 * the newest segment served instead, one discontinuity in between, which lets a player with
 * enough buffered play through a short break without a reload.
 *
 * How Twitch moves a window, as seen on device (the "window <media sequence> [LLLAAA]" log
 * line): in steady live it slides, 15 or 16 segments of about two seconds, the media sequence
 * following. A midroll appends its ad segments behind the live head and ran 13 to 110 seconds
 * in five recorded ones: the head slid out at its normal pace while the ads arrived, the
 * sequence stayed fixed once the window was all ads, up to the last ad segment, and live came
 * back behind the ads, which stay at the head until Twitch drops them. In an earlier capture
 * the live head was kept and the sequence fixed while the ads arrived, a growing window of 15
 * live and 16 ad segments. A session opened during a break, preroll or midroll, is handed the
 * whole break from its start: a few ad segments that grow, then live behind them.
 *
 * The filter is intentionally fail-open: on any parse error the original playlist is returned
 * unmodified so playback is never broken by the ad blocking itself.
 */
public final class AdPlaylistFilter {

    private static final String TAG = "STTV_AdFilter";

    private static final String HOST_SUFFIX = ".ttvnw.net";
    private static final String PLAYLIST_EXTENSION = ".m3u8";

    private static final String MARKER_STITCHED_AD = "twitch-stitched-ad";
    private static final String MARKER_STREAM_SOURCE = "twitch-stream-source";
    //The source marker value when live content is being served; during ads the same marker
    //carries the ad creative id instead (X-TV-TWITCH-STREAM-SOURCE="Amazon|..."), so only
    //this exact value really means the ad window is over
    private static final String MARKER_STREAM_SOURCE_LIVE = "X-TV-TWITCH-STREAM-SOURCE=\"live\"";
    private static final String MARKER_LEGACY_AD_URL = "stitched-ad";
    //Ad segments are titled "Amazon" or "Amazon|<creative id>"
    private static final String MARKER_AD_TITLE = "Amazon";
    private static final String LIVE_SEGMENT_TITLE = "live";
    //SCTE-35 bracket format some edge nodes emit without a twitch-stitched-ad DATERANGE;
    //treated as the same ad region so a pure-SCTE pod is stripped, not passed through
    private static final String TAG_SCTE35_OUT = "#EXT-X-SCTE35-OUT";
    private static final String TAG_SCTE35_IN = "#EXT-X-SCTE35-IN";
    private static final String TAG_CUE_OUT = "#EXT-X-CUE-OUT";
    private static final String TAG_CUE_IN = "#EXT-X-CUE-IN";
    private static final String TAG_DISCONTINUITY = "#EXT-X-DISCONTINUITY";
    //Progress markers of a stitched ad, meaningless once the ad segments are gone
    private static final String MARKER_AD_QUARTILE = "twitch-ad-quartile";
    //Attributes of the stitched-ad DATERANGE that tell when its ad break ends: the ad's start and
    //own duration, the position of the ad in its pod and the filled length of the whole pod
    private static final String ATTR_START_DATE = "START-DATE";
    private static final String ATTR_DURATION = "DURATION";
    private static final String ATTR_AD_POD_FILLED = "X-TV-TWITCH-AD-POD-FILLED-DURATION";
    private static final String ATTR_AD_POD_POSITION = "X-TV-TWITCH-AD-POD-POSITION";
    private static final String TAG_PROGRAM_DATE_TIME = "#EXT-X-PROGRAM-DATE-TIME:";

    public static volatile boolean enabled = true;

    /**
     * Fired (from a player loader thread) when a midroll can no longer be hidden by stripping,
     * the web side is expected to reload the stream in the hope of getting an ad free token.
     */
    public interface AdReloadListener {

        void onAdReloadRequested();
    }

    /**
     * Fired (from a player loader thread) when a media playlist's live edge starts or stops
     * being held by an ad break, so the player side can check isAdHoldActive again.
     */
    public interface AdHoldListener {

        void onAdHoldChanged();
    }

    private static volatile AdReloadListener adReloadListener;
    private static volatile AdHoldListener adHoldListener;

    //Media playlists whose live edge an ad break holds: the window ends in ad content (stripped)
    //or is all ads (freeze frame), so no new live content reaches the player. Keyed by the
    //playlist path, {hold start, last hold served, preroll}. A player that runs dry on a held
    //playlist pauses on its last frame instead of replaying old content through stall resets.
    //preroll is 1 while the window is all ads and no live segment was ever seen for it (a new
    //session that starts with ads): nothing live to freeze on, so the player pauses on the ad
    private static final Map<String, long[]> AD_HOLDS = new HashMap<>();

    //Last reload request per media playlist path, same key as AD_HOLDS. Per playlist, so a
    //preview's ads neither ask for a reload of the stream being watched nor use up its cooldown
    private static final Map<String, Long> AD_RELOADS = new HashMap<>();

    //The ad break a media playlist is in, {when it ends, where the window's leading edge was, time
    //of the pass that saw it there, time of the last pass}, the two first ones on Twitch's clock
    //(the playlist's dates). The seconds left of a freeze are measured on them, see
    //getAdBreakRemainingMs. Same key as AD_HOLDS
    private static final Map<String, long[]> AD_BREAKS = new HashMap<>();
    //A pass older than a few refreshes no longer tells where the window is
    private static final long AD_BREAK_FRESH_MS = 15000;
    //The latest end Twitch declared for a break: what the passes tell about one is logged once
    private static volatile long breakEndLogged;

    //The window slide of a held live edge (see slideWindow), per playlist url
    private static final Map<String, Slide> AD_SLIDES = new HashMap<>();

    //Where the last filter pass of a media playlist path left the live content past its ads,
    //{offset in ms, time of the pass}: the start position once the break is over, see
    //getResumeOffsetMs
    private static final Map<String, long[]> AD_RESUME = new HashMap<>();

    //The numbering of the live segments served so far, per playlist url, see numberSegments
    private static final Map<String, Numbering> AD_NUMBERING = new HashMap<>();

    /**
     * The numbering of a playlist's live segments as the player knows them. Twitch numbers the ads
     * like segments, so the live content past an ad gap does not follow the live content before
     * it: served with Twitch's numbers a window starting there jumps ahead of what the player
     * loaded. Each new live segment is numbered on from the newest one served instead.
     */
    private static final class Numbering {

        //Ranges of Twitch numbers, oldest first: {first number, offset to the served number}. A
        //new one starts wherever the served numbers part with Twitch's
        final List<long[]> ranges = new ArrayList<>();
        long lastTrue = Long.MIN_VALUE;
        long lastNumber;
        //Whether any live segment was served yet
        boolean history;
        //Live was served under numbers of its own: every later window goes on with them
        boolean shifted;
        //Live that did not follow what the player had was served. A window starting on such
        //live needs a discontinuity ahead of it, also once the live before the gap is gone
        boolean jumped;

        //The offset the segments of a Twitch number were (or are the first to be) served under
        long offsetOf(long trueNumber) {
            for (int i = ranges.size() - 1; i >= 0; i--) {
                if (trueNumber >= ranges.get(i)[0]) return ranges.get(i)[1];
            }

            return 0;
        }

        void range(long firstTrue, long offset) {
            //Far more than one window spans
            if (ranges.size() >= 8) ranges.remove(0);

            ranges.add(new long[] {firstTrue, offset});
            shifted |= offset != 0;
        }
    }

    //One window slide: the window it belongs to (media sequence and newest live segment), when
    //its live edge froze, the lead of its first drop, how much was paced out since, and the
    //segments it took off the window head. Those stay out until the window moved past them on
    //its own, see slideWindow
    private static final class Slide {

        //Far more than one window holds; past it the numbering is let go of rather than tracked
        private static final int DROPPED_MAX = 64;

        String key;
        long startedAt;
        long leadMs;
        long pacedMs;
        final List<String> droppedUris = new ArrayList<>();

        Slide(String key, long now) {
            restart(key, now);
        }

        void restart(String key, long now) {
            this.key = key;
            this.startedAt = now;
            this.leadMs = 0;
            this.pacedMs = 0;
        }
    }

    //Minimum time between reload requests of one playlist: the web side walks its ladder of
    //sessions on them, fast enough to try every one within a single ad break
    private static final long RELOAD_COOLDOWN_MS = 15000;

    //Last seen live segment per media playlist url ({EXTINF line, segment uri}), the source of
    //the freeze frame playlist when a window becomes all ad content. Keyed by playlist url so
    //concurrent players (multi view, previews) never freeze on each other's content
    private static final Map<String, String[]> LIVE_SEGMENTS = new HashMap<>();
    //Sessions are few, a size cap with a full clear is enough to drop entries of ended sessions
    private static final int LIVE_SEGMENTS_MAX = 16;
    //Playlist level tags copied over to a freeze frame playlist; segment level tags and the ad
    //DATERANGEs are deliberately left out
    private static final String[] FREEZE_HEADER_TAGS = {
        "#EXT-X-VERSION:",
        "#EXT-X-TARGETDURATION:",
        "#EXT-X-MEDIA-SEQUENCE:",
        "#EXT-X-DISCONTINUITY-SEQUENCE:"
    };
    private static final String END_LIST_TAG = "#EXT-X-ENDLIST";

    //While a freeze frame is served the player stalls on it or reports its playlist as stuck.
    //That is the ad break, not a dead stream, so the player checks must not count it as a failure
    private static volatile long freezeStartedAt;
    private static volatile long freezeServedAt;
    //Freeze frames are served on every playlist refresh, a few seconds apart; a longer gap means
    //the freeze is over (live content is back, or the playlist requests fail)
    static final long FREEZE_ACTIVE_MS = 10000;
    //Longer than any ad break. A freeze lasting more than this no longer excuses player failures,
    //so a stream that never comes back from a break is still declared ended
    static final long FREEZE_EXCUSE_MAX_MS = 300000;
    //A filter pass older than a few refreshes no longer tells where a window starts, its live
    //content moved on since
    static final long RESUME_FRESH_MS = 5000;

    private AdPlaylistFilter() {}

    public static void setEnabled(boolean value) {
        enabled = value;
    }

    /**
     * Whether an ad freeze frame is being served right now, so a player stall or stuck playlist
     * is the ad break and not a dead stream. Stays false for a freeze older than
     * FREEZE_EXCUSE_MAX_MS.
     */
    public static boolean isAdFreezeActive() {
        return isAdFreezeActive(System.currentTimeMillis());
    }

    static boolean isAdFreezeActive(long now) {
        return freezeServedAt > 0 && now - freezeServedAt <= FREEZE_ACTIVE_MS && now - freezeStartedAt <= FREEZE_EXCUSE_MAX_MS;
    }

    static void onFreezeServed(long now) {
        if (now - freezeServedAt > FREEZE_ACTIVE_MS) freezeStartedAt = now;

        freezeServedAt = now;
    }

    public static void setAdReloadListener(AdReloadListener listener) {
        adReloadListener = listener;
    }

    public static void setAdHoldListener(AdHoldListener listener) {
        adHoldListener = listener;
    }

    /**
     * Whether an ad break holds the live edge of this media playlist (its path) right now. Same
     * limits as the freeze excuse: a hold not served for FREEZE_ACTIVE_MS is over, and one older
     * than FREEZE_EXCUSE_MAX_MS no longer counts, so a stream that never comes back still ends.
     */
    public static boolean isAdHoldActive(String playlistPath) {
        return isAdHoldActive(playlistPath, System.currentTimeMillis());
    }

    static boolean isAdHoldActive(String playlistPath, long now) {
        if (playlistPath == null) return false;

        synchronized (AD_HOLDS) {
            long[] hold = AD_HOLDS.get(playlistPath);
            return hold != null && now - hold[1] <= FREEZE_ACTIVE_MS && now - hold[0] <= FREEZE_EXCUSE_MAX_MS;
        }
    }

    /**
     * Whether this media playlist (its path) is held by a preroll right now: all ads with no live
     * segment ever seen for it. Unlike a midroll hold, the player is not running dry, it would
     * play the ad, so the player side pauses it as soon as it is ready.
     */
    public static boolean isAdPrerollActive(String playlistPath) {
        return isAdPrerollActive(playlistPath, System.currentTimeMillis());
    }

    static boolean isAdPrerollActive(String playlistPath, long now) {
        if (!isAdHoldActive(playlistPath, now)) return false;

        synchronized (AD_HOLDS) {
            long[] hold = AD_HOLDS.get(playlistPath);
            return hold != null && hold[2] == 1;
        }
    }

    static void onAdHoldServed(String playlistPath, long now, boolean preroll) {
        if (playlistPath == null) return;

        boolean started;
        synchronized (AD_HOLDS) {
            long[] hold = AD_HOLDS.get(playlistPath);
            started = hold == null || now - hold[1] > FREEZE_ACTIVE_MS;

            if (started) {
                //Sessions that ended mid break never get cleared, same size cap as LIVE_SEGMENTS
                if (AD_HOLDS.size() >= LIVE_SEGMENTS_MAX) AD_HOLDS.clear();
                AD_HOLDS.put(playlistPath, new long[] { now, now, preroll ? 1 : 0 });
            } else {
                hold[1] = now;
                hold[2] = preroll ? 1 : 0;
            }
        }

        if (started) notifyAdHoldChanged();
    }

    static void onAdHoldOver(String playlistPath) {
        if (playlistPath == null) return;

        boolean ended;
        synchronized (AD_HOLDS) {
            ended = AD_HOLDS.remove(playlistPath) != null;
        }

        if (ended) notifyAdHoldChanged();
    }

    private static void notifyAdHoldChanged() {
        AdHoldListener listener = adHoldListener;
        if (listener != null) listener.onAdHoldChanged();
    }

    //Ads holding the live edge (window ends in ads, or is all ads) are worth escaping, and the
    //request goes out at once: the web side only probes new sessions on it, an ad free one is kept
    //for the freeze and only switched to once the picture runs dry. Ads left at the head of the
    //window with live content after them are the tail of a break that already ended: they scroll
    //out on their own within a few refreshes, and a reload there only restarts playback on a
    //fresh session for nothing
    private static void requestAdReloadIfNeeded(String playlistPath, boolean allAds, boolean holdsLiveEdge, long now) {
        if (playlistPath == null || (!allAds && !holdsLiveEdge)) return;

        boolean request = false;

        synchronized (AD_RELOADS) {
            Long lastRequest = AD_RELOADS.get(playlistPath);

            if (lastRequest != null && now - lastRequest < RELOAD_COOLDOWN_MS) return;

            //Sessions that ended mid break never get cleared, same size cap as LIVE_SEGMENTS
            if (AD_RELOADS.size() >= LIVE_SEGMENTS_MAX) AD_RELOADS.clear();

            AD_RELOADS.put(playlistPath, now);
            request = true;
        }

        AdReloadListener listener = adReloadListener;
        if (request && listener != null) {
            Log.i(TAG, "requesting a stream reload to escape ads");
            listener.onAdReloadRequested();
        }
    }

    private static void resetAdReloadTracking(String playlistPath) {
        if (playlistPath == null) return;

        synchronized (AD_RELOADS) {
            AD_RELOADS.remove(playlistPath);
        }
    }

    /**
     * Remembers the ad break a media playlist is in: breakEndMs is when Twitch says the break
     * ends and edgeMs where the window's leading edge was at the time of the pass, both on
     * Twitch's clock (the playlist's dates), negative when the pass did not tell.
     */
    static void onAdBreak(String playlistPath, long breakEndMs, long edgeMs, long now) {
        if (playlistPath == null) return;

        synchronized (AD_BREAKS) {
            long[] adBreak = AD_BREAKS.get(playlistPath);

            if (adBreak == null) {
                if (breakEndMs < 0) return;

                //Sessions that ended mid break never get cleared, same size cap as LIVE_SEGMENTS
                if (AD_BREAKS.size() >= LIVE_SEGMENTS_MAX) AD_BREAKS.clear();

                adBreak = new long[] {0, -1, now, now};
                AD_BREAKS.put(playlistPath, adBreak);
            }

            //Twitch declares a pod one ad at a time, the end it tells never moves earlier
            if (breakEndMs >= 0) adBreak[0] = Math.max(adBreak[0], breakEndMs);

            //Nor does the window. An edge seen again says nothing new about the time (two passes
            //often fall in the same segment), only one that moved on places it in time again
            if (edgeMs > adBreak[1]) {
                adBreak[1] = edgeMs;
                adBreak[2] = now;
            }

            adBreak[3] = now;
        }
    }

    private static void clearAdBreak(String playlistPath) {
        if (playlistPath == null) return;

        synchronized (AD_BREAKS) {
            AD_BREAKS.remove(playlistPath);
        }
    }

    /**
     * How much of the ad break a player held on this media playlist (its path) still has ahead,
     * in ms, from the length Twitch declares for the break and the window's own dates. Zero once
     * that is over, negative when Twitch tells no length or the break was not seen lately.
     */
    public static long getAdBreakRemainingMs(String playlistPath) {
        return getAdBreakRemainingMs(playlistPath, System.currentTimeMillis());
    }

    static long getAdBreakRemainingMs(String playlistPath, long now) {
        if (playlistPath == null) return -1;

        synchronized (AD_BREAKS) {
            long[] adBreak = AD_BREAKS.get(playlistPath);

            if (adBreak == null || adBreak[0] <= 0 || adBreak[1] < 0 || now - adBreak[3] > AD_BREAK_FRESH_MS) return -1;

            //The window's leading edge moved on at real time since the pass that dated it
            return Math.max(0, adBreak[0] - (adBreak[1] + (now - adBreak[2])));
        }
    }

    /**
     * Where a player on this media playlist (its path) should start once its ad hold is over: the
     * position of the first live segment past the ads, as its last filter pass left the window, so
     * the end of the break is not replayed. Negative when that pass saw no ad or is too old to
     * still describe the window.
     */
    public static long getResumeOffsetMs(String playlistPath) {
        return getResumeOffsetMs(playlistPath, System.currentTimeMillis());
    }

    static long getResumeOffsetMs(String playlistPath, long now) {
        if (playlistPath == null) return -1;

        synchronized (AD_RESUME) {
            long[] resume = AD_RESUME.get(playlistPath);

            return resume != null && now - resume[1] <= RESUME_FRESH_MS ? resume[0] : -1;
        }
    }

    private static void onResumeOffset(String playlistPath, long offsetMs, long now) {
        if (playlistPath == null) return;

        synchronized (AD_RESUME) {
            if (offsetMs < 0) {
                AD_RESUME.remove(playlistPath);
            } else {
                //Sessions are few, same size cap as LIVE_SEGMENTS
                if (AD_RESUME.size() >= LIVE_SEGMENTS_MAX) AD_RESUME.clear();

                AD_RESUME.put(playlistPath, new long[] {offsetMs, now});
            }
        }
    }

    /**
     * Whether a request for this uri should be filtered. Only Twitch media playlists are of
     * interest; segments and everything else flow through untouched.
     */
    public static boolean shouldFilter(Uri uri) {
        if (uri == null || uri.getHost() == null) return false;

        String path = uri.getPath();
        return uri.getHost().endsWith(HOST_SUFFIX) && path != null && path.endsWith(PLAYLIST_EXTENSION);
    }

    /**
     * Reads the whole response and, when filtering applies, returns the scrubbed bytes. Returns
     * null when the response must not be buffered (the caller then reads the stream normally).
     */
    public static byte[] readAndFilter(Uri uri, InputStream inputStream) throws IOException {
        return readAndFilter(uri, inputStream, System.currentTimeMillis());
    }

    static byte[] readAndFilter(Uri uri, InputStream inputStream, long now) throws IOException {
        if (!enabled || !shouldFilter(uri)) return null;

        byte[] original = ByteStreams.toByteArray(inputStream);

        try {
            FilterResult result = filter(original, uri.toString(), now);
            String playlistPath = uri.getPath();

            if (result == null) {
                //No ad content, playback is clean
                resetAdReloadTracking(playlistPath);
                onResumeOffset(playlistPath, -1, now);
                onAdHoldOver(playlistPath);
                return original;
            }

            if (result.holdsLiveEdge) onAdHoldServed(playlistPath, now, result.preroll);
            else onAdHoldOver(playlistPath);

            onResumeOffset(playlistPath, result.resumeOffsetMs, now);
            requestAdReloadIfNeeded(playlistPath, result.allAds, result.holdsLiveEdge, now);

            return result.playlist != null ? result.playlist : original;
        } catch (Exception e) {
            // Fail-open, never let the filter break playback
            Log.e(TAG, "playlist filter error, returning original playlist", e);

            return original;
        }
    }

    /**
     * The outcome of a filter pass: the scrubbed playlist (null when the original must be
     * served), whether the whole window turned out to be ad content, and where the live content
     * past the ads starts in the scrubbed playlist.
     */
    private static class FilterResult {

        final byte[] playlist;
        final boolean allAds;
        //The window ends in ad content, no new live content reaches the player until the break ends
        final boolean holdsLiveEdge;
        //All ads and nothing live seen yet: the ad is served as is, the player pauses on it
        final boolean preroll;
        //Duration of the live segments before the last ad segment of the window: a player
        //restarting there picks up with the first live segment past the ads
        final long resumeOffsetMs;

        FilterResult(byte[] playlist, boolean allAds, boolean holdsLiveEdge) {
            this(playlist, allAds, holdsLiveEdge, false, 0);
        }

        FilterResult(byte[] playlist, boolean allAds, boolean holdsLiveEdge, boolean preroll) {
            this(playlist, allAds, holdsLiveEdge, preroll, 0);
        }

        FilterResult(byte[] playlist, boolean allAds, boolean holdsLiveEdge, boolean preroll, long resumeOffsetMs) {
            this.playlist = playlist;
            this.allAds = allAds;
            this.holdsLiveEdge = holdsLiveEdge;
            this.preroll = preroll;
            this.resumeOffsetMs = resumeOffsetMs;
        }
    }

    /**
     * Returns the filter outcome, or null when the playlist has no ad content. The playlist url
     * keys the live segment memory used to build freeze frame playlists.
     */
    private static FilterResult filter(byte[] playlistBytes, String playlistUrl, long now) {
        String playlist = new String(playlistBytes, StandardCharsets.UTF_8);

        // Playlists are small, a simple split is cheaper than a streaming parser
        String[] lines = playlist.split("\n");
        List<String> out = new ArrayList<>(lines.length);

        boolean inAdRegion = false;
        int removedSegments = 0;
        int removedAtHead = 0;
        boolean seenKeptSegment = false;
        boolean lastSegmentIsAd = false;
        String lastLiveExtInf = null;
        String lastLiveUri = null;
        int headLiveSegments = 0;
        long liveMs = 0;
        long livePastAdsMs = 0;
        //The window as it came, one letter per segment (live or ad), for the log of an ad break
        StringBuilder windowShape = new StringBuilder(lines.length / 3);
        //Twitch numbers every segment, ads included. The live ones kept, {number, duration in ms,
        //1 when an ad or a discontinuity of Twitch's own comes ahead of it}, for numberSegments
        long mediaSequence = 0;

        try {
            mediaSequence = Long.parseLong(mediaSequenceOf(lines));
        } catch (NumberFormatException e) {
            //No usable media sequence, the numbers count from here
        }

        //The stitched ad markers of the window, and when the break they declare ends, in Twitch's
        //own dates: how long a freeze on this playlist lasts (see getAdBreakRemainingMs)
        boolean sawStitched = false;
        long breakStartMs = -1;
        long breakEndMs = -1;
        //The date of the window's last dated segment and how much segment follows it undated:
        //the dates of a break tell how much of it is left. One date is parsed per pass, not one
        //per segment
        String segmentDate = null;
        String lastSegmentDate = null;
        long undatedMs = 0;
        long edgeMs = -1;

        int segmentIndex = 0;
        boolean boundary = false;
        List<long[]> keptSegments = new ArrayList<>(lines.length / 3);

        for (int i = 0; i < lines.length; i++) {
            String line = lines[i].trim();

            //The discontinuities of the window go, numberSegments puts back a single one where
            //the served content jumps
            if (line.equals(TAG_DISCONTINUITY)) {
                boundary = true;
                continue;
            }

            // SCTE-35 markers delimit an ad insertion window, the SSAI DATERANGE marks a
            // twitch-stitched-ad region; both only exist to describe ads, so they are dropped.
            // CUE-OUT/CUE-IN is the other SCTE bracket some edge nodes emit instead of the
            // DATERANGE pair, so it opens/closes the same ad region
            if (line.startsWith(TAG_SCTE35_OUT) || line.startsWith(TAG_SCTE35_IN)) {
                inAdRegion = line.startsWith(TAG_SCTE35_OUT);
                continue;
            }

            if (line.startsWith(TAG_CUE_OUT)) {
                inAdRegion = true;
                continue;
            } else if (line.startsWith(TAG_CUE_IN)) {
                inAdRegion = false;
                continue;
            }

            if (line.startsWith("#EXT-X-DATERANGE")) {
                if (line.contains(MARKER_STITCHED_AD)) {
                    inAdRegion = true;
                    sawStitched = true;

                    //How long the break lasts, for the seconds left of the hold label. Twitch
                    //declares the whole pod on its first ad only, the others date their own end
                    long adStartMs = isoDateMs(attributeOf(line, ATTR_START_DATE));
                    if (adStartMs >= 0) {
                        breakStartMs = Math.max(breakStartMs, adStartMs);

                        long adEndMs = adStartMs + attributeMs(line, ATTR_DURATION);
                        String adPosition = attributeOf(line, ATTR_AD_POD_POSITION);
                        if (adPosition == null || adPosition.equals("0")) {
                            adEndMs = Math.max(adEndMs, adStartMs + attributeMs(line, ATTR_AD_POD_FILLED));
                        }

                        breakEndMs = Math.max(breakEndMs, adEndMs);
                    }
                    continue;
                } else if (line.contains(MARKER_STREAM_SOURCE)) {
                    //Live content resumed after the ad; only when the marker really says live,
                    //during an ad it describes the ad creative instead
                    if (line.contains(MARKER_STREAM_SOURCE_LIVE)) {
                        inAdRegion = false;
                    } else if (inAdRegion) {
                        //The ad's own source marker
                        continue;
                    }
                } else if (line.contains(MARKER_AD_QUARTILE)) {
                    continue;
                }
            } else if (line.startsWith("#EXT-X-SCTE35") || line.startsWith("#EXT-X-ASSET")) {
                // Leftover SSAI signalling tags
                continue;
            }

            if (line.startsWith(TAG_PROGRAM_DATE_TIME)) {
                //Dates the segment that follows it, read here since ad regions drop theirs below
                segmentDate = line;
            }

            //While inside an ad region the remaining tags only describe ad content (its init
            //segment for one), dropping them avoids orphan PROGRAM-DATE-TIME entries
            //mis-timestamping the next kept segment
            if (
                inAdRegion &&
                (line.startsWith("#EXT-X-PROGRAM-DATE-TIME") || line.startsWith("#EXT-X-BYTERANGE") || line.startsWith("#EXT-X-MAP:"))
            ) {
                continue;
            }

            if (line.startsWith("#EXTINF")) {
                //Ad segments are never titled "live", so a live title also ends any ad region
                //whose end marker may be missing
                if (inAdRegion && segmentTitleIs(line, LIVE_SEGMENT_TITLE)) inAdRegion = false;

                int segmentLine = findSegmentUri(lines, i + 1);
                long durationMs = segmentLine != -1 ? segmentDurationMs(line) : 0;

                //Ads and live alike: the window's end is the end of its last segment, whichever
                if (segmentDate != null) {
                    lastSegmentDate = segmentDate;
                    segmentDate = null;
                    undatedMs = 0;
                }
                undatedMs += durationMs;

                if (segmentLine != -1 && isAdSegment(line, lines[segmentLine].trim(), inAdRegion)) {
                    removedSegments++;
                    windowShape.append('A');
                    lastSegmentIsAd = true;
                    if (!seenKeptSegment) removedAtHead++;
                    //Live content from here on is past the ads
                    livePastAdsMs = 0;

                    // Drop the EXTINF, everything between it and the uri (PROGRAM-DATE-TIME and
                    // related) plus the uri itself
                    i = segmentLine;
                    segmentIndex++;
                    boundary = true;
                    continue;
                }

                seenKeptSegment = true;
                windowShape.append('L');
                lastSegmentIsAd = false;

                keptSegments.add(new long[] {mediaSequence + segmentIndex, durationMs, boundary ? 1 : 0});
                segmentIndex++;
                boundary = false;

                //Remember the newest live segment, it becomes the freeze frame when the whole
                //window turns into ad content
                if (segmentLine != -1) {
                    lastLiveExtInf = line;
                    lastLiveUri = lines[segmentLine].trim();

                    liveMs += durationMs;
                    livePastAdsMs += durationMs;
                    if (removedSegments == 0) headLiveSegments++;
                }
            } else if (!line.isEmpty() && !line.startsWith("#")) {
                seenKeptSegment = true;
            } else if (line.startsWith("#EXT-X-TWITCH-PREFETCH:") && (inAdRegion || line.contains(MARKER_LEGACY_AD_URL))) {
                // Never prefetch an ad segment
                continue;
            }

            out.add(line);
        }

        if (lastLiveUri != null && playlistUrl != null) {
            synchronized (LIVE_SEGMENTS) {
                if (LIVE_SEGMENTS.size() >= LIVE_SEGMENTS_MAX) LIVE_SEGMENTS.clear();

                LIVE_SEGMENTS.put(playlistUrl, new String[] {lastLiveExtInf, lastLiveUri});
            }
        }

        int prefetches = 0;
        if (removedSegments > 0) {
            for (String line : lines) {
                if (line.startsWith("#EXT-X-TWITCH-PREFETCH:")) prefetches++;
            }

            Log.i(TAG, "window " + mediaSequenceOf(lines) + " [" + windowShape + "] + " + prefetches + " prefetch");
        }

        String playlistPath = playlistUrl != null ? Uri.parse(playlistUrl).getPath() : null;

        if (lastSegmentDate != null) {
            long lastSegmentStartMs = isoDateMs(lastSegmentDate.substring(TAG_PROGRAM_DATE_TIME.length()));
            if (lastSegmentStartMs >= 0) edgeMs = lastSegmentStartMs + undatedMs;
        }

        //Every pass that shows the break, its marker or its ads, places its window in time again
        //for the seconds left. A window without a trace of it forgets the break
        if (sawStitched || removedSegments > 0) onAdBreak(playlistPath, breakEndMs, edgeMs, now);
        else clearAdBreak(playlistPath);

        if (breakEndMs > breakEndLogged) {
            breakEndLogged = breakEndMs;
            String declared = "the break is declared to end " + (breakEndMs - Math.max(breakStartMs, 0)) / 1000 + " s after its start";
            Log.i(TAG, declared + (breakStartMs < 0 || edgeMs < 0 ? "" : ", the window's end " + (edgeMs - breakStartMs) / 1000 + " s after it"));
        }

        if (removedSegments == 0) {
            //No ad content. The window is served as it came, unless a slide still takes segments
            //off its head (those stay out as long as the window holds them, see carrySlide) or the
            //numbering of an earlier break still applies (see numberSegments)
            boolean carried = carrySlide(playlistUrl, out);

            if (!carried && !isRenumbered(playlistUrl)) return null;

            if (carried) {
                Log.i(TAG, "window " + mediaSequenceOf(lines) + " [" + windowShape + "] + " + prefetches + " prefetch");
                Log.i(TAG, "carried " + (windowShape.length() - segmentCount(out)) + " slid out segment(s)");
            }

            return new FilterResult(joinLines(numberSegments(playlistUrl, out, keptSegments)), false, false, false, -1);
        }

        if (!seenKeptSegment) {
            //The whole window is ad content. Freeze on the last live segment seen for this
            //playlist so the player shows a still frame instead of the ad and simply waits out
            //the break; the escape reloads keep running underneath looking for a clean session
            String[] liveSegment = playlistUrl != null ? getLiveSegment(playlistUrl) : null;

            if (liveSegment != null) {
                Log.i(TAG, "playlist is all ad content, freezing on the last live segment");
                onFreezeServed(now);

                return new FilterResult(freezePlaylist(lines, liveSegment, removedSegments), true, true);
            }

            //Nothing live was ever seen for this playlist (a preroll on a brand new session),
            //there is no segment to freeze on and serving an empty playlist would end with a
            //PlaylistStuckException. Serve the ad as is and mark a preroll hold: the player
            //pauses on its first frame and restarts at the live edge once the preroll is over
            Log.i(TAG, "playlist is all ad content with no live segment to freeze on, holding on the preroll");

            return new FilterResult(null, true, true, true);
        }

        //Live content with ads at its end: nothing new arrives until the break is over, so from
        //now on only the slide changes the window (see slideWindow). The last live segment stays,
        //and so does everything past the ads
        int segmentsBefore = segmentCount(out);
        long durationBeforeMs = segmentsDurationMs(out);

        if (lastSegmentIsAd) {
            slideWindow(playlistUrl, out, headLiveSegments - 1, mediaSequenceOf(lines) + "|" + lastLiveUri, now);
        } else if (removedAtHead > 0) {
            //The window starts with ads, what a slide took off its head is long gone
            clearSlide(playlistUrl);
        } else {
            //Live content is arriving again, the window moves on its own. What the slide took off
            //the head stays out, its numbers must not go back
            carrySlide(playlistUrl, out);
        }

        out = numberSegments(playlistUrl, out, keptSegments);

        int slid = segmentsBefore - segmentCount(out);

        Log.i(TAG, "removed " + removedSegments + " ad segment(s)" + (slid > 0 ? ", slid " + slid + " live segment(s)" : ""));

        //The player was served the window without the head the slide took off, so the live content
        //past the ads starts that much earlier for it
        long resumeOffsetMs = liveMs - livePastAdsMs - (durationBeforeMs - segmentsDurationMs(out));

        return new FilterResult(joinLines(out), false, lastSegmentIsAd, false, Math.max(0, resumeOffsetMs));
    }

    /**
     * Whether a window without ads of this playlist still needs the filter: live was served whose
     * numbers no longer match Twitch's, so every later window goes on with them.
     */
    private static boolean isRenumbered(String playlistUrl) {
        if (playlistUrl == null) return false;

        synchronized (AD_NUMBERING) {
            Numbering numbering = AD_NUMBERING.get(playlistUrl);

            return numbering != null && numbering.history && (numbering.shifted || numbering.jumped);
        }
    }

    /**
     * Numbers the live segments of a stripped window the way the player takes them, see
     * {@link Numbering}. The segments served before keep their numbers, new live is numbered on
     * from the newest segment served, and a single discontinuity tag goes where the content jumps:
     * past an ad gap, or where Twitch marks a discontinuity of its own. Whatever the ads left
     * between the segments (their init segment, progress markers, the doubled discontinuity tags)
     * is not carried over. The media sequence line follows.
     * Returns the given list when nothing of it applies, a rebuilt one otherwise. Only the head of
     * the window may be missing from the kept segments (see slideWindow), they match the
     * segments of the list in order.
     */
    private static List<String> numberSegments(String playlistUrl, List<String> out, List<long[]> kept) {
        int count = segmentCount(out);
        //The slide may have taken the head of the window off: the segments of the list start
        //this far into the kept ones
        int first = kept.size() - count;
        //The number of the first segment and where the discontinuity tags go
        long firstNumber = 0;
        boolean[] tags = new boolean[count];

        for (int i = 0; i < count; i++) tags[i] = kept.get(first + i)[2] == 1;

        if (playlistUrl != null && count > 0) {
            synchronized (AD_NUMBERING) {
                Numbering numbering = AD_NUMBERING.get(playlistUrl);

                //Twitch's numbers went backwards, the stream came back on new ones: what was
                //served before says nothing about this window, it starts over on Twitch's numbers
                if (numbering != null && numbering.history && kept.get(kept.size() - 1)[0] < numbering.lastTrue) numbering = null;

                if (numbering == null) {
                    //Sessions are few, same size cap as LIVE_SEGMENTS
                    if (AD_NUMBERING.size() >= LIVE_SEGMENTS_MAX) AD_NUMBERING.clear();

                    numbering = new Numbering();
                    AD_NUMBERING.put(playlistUrl, numbering);
                }

                //The live served before comes first in the window, what follows it is new
                int servedCount = 0;

                while (numbering.history && servedCount < count && kept.get(first + servedCount)[0] <= numbering.lastTrue) servedCount++;

                boolean hasNew = servedCount < count;
                //Twitch spent numbers on the ads, or on live the window skipped, between what the
                //player has and the new live
                boolean jump = hasNew && numbering.history && kept.get(first + servedCount)[0] > numbering.lastTrue + 1;

                //The new live comes right after the newest segment served; live that follows on
                //from the live before it keeps that offset
                long newOffset = hasNew && numbering.history ? numbering.lastNumber + 1 - kept.get(first + servedCount)[0] : 0;

                firstNumber = kept.get(first)[0] + (servedCount > 0 ? numbering.offsetOf(kept.get(first)[0]) : newOffset);

                //The window starts on live that does not follow what came before it in the window
                if (servedCount == 0 && numbering.history && (jump || numbering.jumped)) tags[0] = true;

                if (hasNew) {
                    if (numbering.ranges.isEmpty() || jump) numbering.range(kept.get(first + servedCount)[0], newOffset);

                    numbering.lastTrue = kept.get(kept.size() - 1)[0];
                    numbering.lastNumber = kept.get(kept.size() - 1)[0] + newOffset;
                    numbering.history = true;
                    numbering.jumped |= jump;
                }
            }
        }

        boolean rebuild = false;

        for (boolean tag : tags) rebuild |= tag;

        List<Integer> extInfs = extInfIndices(out);
        //A window whose numbers did not move needs no new list
        rebuild |= out.indexOf("#EXT-X-MEDIA-SEQUENCE:" + firstNumber) == -1;

        if (!rebuild || extInfs.isEmpty()) return out;

        List<String> result = new ArrayList<>(out.size() + count);
        int end = -1;

        //The playlist level tags, up to the init segment or the date time of the first segment
        int firstStart = blockStart(out, extInfs.get(0));

        for (int i = 0; i < firstStart; i++) result.add(out.get(i));

        for (int i = 0; i < count; i++) {
            if (tags[i]) result.add(TAG_DISCONTINUITY);

            int start = blockStart(out, extInfs.get(i));

            end = uriEnd(out, extInfs.get(i));

            for (int j = start; j <= end; j++) result.add(out.get(j));
        }

        //Whatever follows the last segment, Twitch's prefetch tags for one
        for (int i = end + 1; i < out.size(); i++) result.add(out.get(i));

        setMediaSequence(result, firstNumber);

        return result;
    }

    //The indexes of the EXTINF lines of a filtered playlist
    private static List<Integer> extInfIndices(List<String> out) {
        List<Integer> indexes = new ArrayList<>();

        for (int i = 0; i < out.size(); i++) {
            if (out.get(i).startsWith("#EXTINF")) indexes.add(i);
        }

        return indexes;
    }

    //Where a segment begins: its EXTINF line, with the init segment and the date time tags
    //directly ahead of it (they belong to the segment and not to the playlist level tags)
    private static int blockStart(List<String> out, int extInfIndex) {
        int start = extInfIndex;

        while (
            start > 0 &&
            (out.get(start - 1).startsWith("#EXT-X-PROGRAM-DATE-TIME") || out.get(start - 1).startsWith("#EXT-X-MAP:"))
        ) {
            start--;
        }

        return start;
    }

    //The line the segment of an EXTINF line ends with, its uri; the EXTINF line itself when it
    //has none
    private static int uriEnd(List<String> out, int extInfIndex) {
        for (int i = extInfIndex + 1; i < out.size(); i++) {
            String line = out.get(i);

            if (line.startsWith("#EXTINF")) break;

            if (!line.isEmpty() && !line.startsWith("#")) return i;
        }

        return extInfIndex;
    }

    //Sets the media sequence of a filtered playlist
    private static void setMediaSequence(List<String> lines, long sequence) {
        for (int i = 0; i < lines.size(); i++) {
            if (lines.get(i).startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
                lines.set(i, "#EXT-X-MEDIA-SEQUENCE:" + sequence);
                return;
            }
        }
    }

    /**
     * Keeps the window of a held live edge changing. Once a break holds the live edge no live
     * segment arrives; while Twitch leaves the window head alone the stripped window is the same
     * from refresh to refresh and the player reports its playlist stuck (three target durations
     * without a change) and resets, although it may still have plenty of stream buffered. The
     * window slides on its own instead: the oldest live segments, long buffered by the player,
     * are dropped at the pace the window normally moves at, one segment per segment duration. It
     * moves at once when the edge freezes, the last change the player saw is a segment old
     * already by then. Only the segments ahead of the first ad are touched, at most droppable of
     * them. Every segment ever dropped stays out of the head for as long as the window holds it,
     * also once live content is back (see carrySlide): a playlist is only accepted when it is
     * newer than the one before, and bringing a dropped segment back would move every segment
     * back to an older number.
     */
    private static void slideWindow(String playlistUrl, List<String> out, int droppable, String key, long now) {
        if (playlistUrl == null) return;

        Slide slide;
        boolean frozen;

        synchronized (AD_SLIDES) {
            slide = AD_SLIDES.get(playlistUrl);
            //No slide on record: the edge froze since the previous refresh
            frozen = slide == null;

            if (frozen) {
                //Sessions are few, same size cap as LIVE_SEGMENTS
                if (AD_SLIDES.size() >= LIVE_SEGMENTS_MAX) AD_SLIDES.clear();

                slide = new Slide(key, now);
                AD_SLIDES.put(playlistUrl, slide);
            } else if (!slide.key.equals(key)) {
                //Twitch moved the window itself since the last refresh, nothing to pace for now
                slide.restart(key, now);
            }

            int dropped = carryLocked(slide, out);

            //The edge just froze. The last change the player saw is the previous live segment, up to
            //a segment old already, so the window moves at once and keeps a lead of that segment
            long headMs = frozen ? headSegmentDurationMs(out) : 0;

            if (headMs > 0 && segmentCount(out) > 1) {
                slide.droppedUris.add(headSegmentUri(out));
                dropHeadSegment(out);

                slide.leadMs = headMs;
                slide.pacedMs = headMs;
                dropped++;
            }

            //The window's own pace from there, a segment per segment duration
            long elapsedMs = now - slide.startedAt + slide.leadMs;

            while (dropped < droppable && segmentCount(out) > 1) {
                headMs = headSegmentDurationMs(out);
                if (headMs <= 0 || slide.pacedMs + headMs > elapsedMs) break;

                slide.droppedUris.add(headSegmentUri(out));
                dropHeadSegment(out);

                slide.pacedMs += headMs;
                dropped++;
            }
        }
    }

    private static void clearSlide(String playlistUrl) {
        if (playlistUrl == null) return;

        synchronized (AD_SLIDES) {
            AD_SLIDES.remove(playlistUrl);
        }
    }

    /**
     * Takes the segments a slide dropped earlier back off the head of a stripped playlist, as
     * long as the window still holds them, see slideWindow. The newest segment stays, an empty
     * playlist would end playback. Returns false when nothing was left to take off, which also
     * ends the slide.
     */
    private static boolean carrySlide(String playlistUrl, List<String> out) {
        if (playlistUrl == null) return false;

        synchronized (AD_SLIDES) {
            Slide slide = AD_SLIDES.get(playlistUrl);
            if (slide == null) return false;

            boolean carried = carryLocked(slide, out) > 0;

            //Nothing of it left in the window, the window moved past it on its own
            if (slide.droppedUris.isEmpty()) AD_SLIDES.remove(playlistUrl);

            return carried;
        }
    }

    //The carrying part of both, under the slide lock: the segments of the list that are the head
    //of the playlist go, in order. Returns how many
    private static int carryLocked(Slide slide, List<String> out) {
        //Segments the window moved past on its own are through being carried
        slide.droppedUris.retainAll(segmentUris(out));

        if (slide.droppedUris.size() >= Slide.DROPPED_MAX) slide.droppedUris.clear();

        int carried = 0;

        while (segmentCount(out) > 1 && carried < slide.droppedUris.size() && slide.droppedUris.get(carried).equals(headSegmentUri(out))) {
            dropHeadSegment(out);

            carried++;
        }

        return carried;
    }

    //Duration in ms of the segment an EXTINF line describes, 0 when it does not parse
    private static long segmentDurationMs(String extInfLine) {
        int commaIndex = extInfLine.indexOf(',');
        if (commaIndex < 0) return 0;

        try {
            return (long) (Float.parseFloat(extInfLine.substring("#EXTINF:".length(), commaIndex).trim()) * 1000);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    /**
     * The value of an attribute of a DATERANGE tag, with its quotes off, or null when the tag has
     * no such attribute. A quoted value may hold commas, so the attribute list is walked.
     */
    private static String attributeOf(String tag, String name) {
        int index = tag.indexOf(':') + 1;
        if (index <= 0) return null;

        int end = tag.length();

        while (index < end) {
            int equals = tag.indexOf('=', index);
            if (equals == -1) return null;

            boolean quoted = equals + 1 < end && tag.charAt(equals + 1) == '"';
            int valueEnd;

            if (quoted) {
                int closingQuote = tag.indexOf('"', equals + 2);
                if (closingQuote == -1) return null;
                valueEnd = closingQuote + 1;
            } else {
                int comma = tag.indexOf(',', equals);
                valueEnd = comma == -1 ? end : comma;
            }

            if (tag.startsWith(name, index) && index + name.length() == equals) {
                return quoted ? tag.substring(equals + 2, valueEnd - 1) : tag.substring(equals + 1, valueEnd);
            }

            index = valueEnd + 1;
        }

        return null;
    }

    //A DATERANGE attribute that is a duration in seconds, in ms, 0 when it is missing or no number
    private static long attributeMs(String tag, String name) {
        String value = attributeOf(tag, name);
        if (value == null) return 0;

        try {
            return (long) (Double.parseDouble(value.trim()) * 1000);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    /**
     * The time of a date Twitch writes in a playlist (2026-10-24T06:50:37.698Z, an ISO 8601
     * instant in UTC or with an offset), in ms since the epoch, negative when it does not parse.
     * Dated by hand, java.time only came with API 26.
     */
    private static long isoDateMs(String value) {
        if (value == null) return -1;
        value = value.trim();
        if (value.length() < 19) return -1;

        try {
            boolean valid =
                value.charAt(4) == '-' && value.charAt(7) == '-' && value.charAt(10) == 'T' && value.charAt(13) == ':' && value.charAt(16) == ':';
            if (!valid) return -1;

            Calendar calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.US);
            calendar.clear();
            calendar.setLenient(false);
            calendar.set(
                Integer.parseInt(value.substring(0, 4)),
                Integer.parseInt(value.substring(5, 7)) - 1,
                Integer.parseInt(value.substring(8, 10)),
                Integer.parseInt(value.substring(11, 13)),
                Integer.parseInt(value.substring(14, 16)),
                Integer.parseInt(value.substring(17, 19))
            );
            long ms = calendar.getTimeInMillis();

            int index = 19;

            //Fractions of a second, any number of digits, cut to the ms
            if (index < value.length() && value.charAt(index) == '.') {
                int start = ++index;
                while (index < value.length() && Character.isDigit(value.charAt(index))) index++;

                int digits = index - start;
                if (digits == 0) return -1;

                ms += Integer.parseInt((value.substring(start, index) + "000").substring(0, 3));
            }

            //A zone offset instead of UTC
            if (index < value.length() && (value.charAt(index) == '+' || value.charAt(index) == '-')) {
                if (index + 6 > value.length()) return -1;

                long offsetMs =
                    (Long.parseLong(value.substring(index + 1, index + 3)) * 60 + Long.parseLong(value.substring(index + 4, index + 6))) * 60000;
                ms -= value.charAt(index) == '+' ? offsetMs : -offsetMs;
            }

            return ms;
        } catch (Exception e) {
            return -1;
        }
    }

    //The media sequence tag value of a playlist, empty when there is none
    private static String mediaSequenceOf(String[] lines) {
        for (String line : lines) {
            if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) return line.substring("#EXT-X-MEDIA-SEQUENCE:".length()).trim();
        }

        return "";
    }

    //How many segments a filtered playlist holds
    private static int segmentCount(List<String> lines) {
        int count = 0;

        for (String line : lines) {
            if (line.startsWith("#EXTINF")) count++;
        }

        return count;
    }

    //Duration in ms of every segment of a filtered playlist together
    private static long segmentsDurationMs(List<String> lines) {
        long ms = 0;

        for (String line : lines) {
            if (line.startsWith("#EXTINF")) ms += segmentDurationMs(line);
        }

        return ms;
    }

    //Duration in ms of the first segment of a filtered playlist, 0 when it has none
    private static long headSegmentDurationMs(List<String> out) {
        for (String line : out) {
            if (line.startsWith("#EXTINF")) return segmentDurationMs(line);
        }

        return 0;
    }

    //The uri of the first segment of a filtered playlist, null when it has none
    private static String headSegmentUri(List<String> out) {
        boolean afterExtInf = false;

        for (String line : out) {
            if (line.startsWith("#EXTINF")) {
                afterExtInf = true;
            } else if (afterExtInf && !line.isEmpty() && !line.startsWith("#")) {
                return line;
            }
        }

        return null;
    }

    //The uris of the segments of a filtered playlist, the lines that are no tags
    private static List<String> segmentUris(List<String> out) {
        List<String> uris = new ArrayList<>(out.size());

        for (String line : out) {
            if (!line.isEmpty() && !line.startsWith("#")) uris.add(line);
        }

        return uris;
    }

    /**
     * Removes the first segment of a filtered playlist with its own tags (the program date time
     * ahead of it), leaving the playlist level tags in place.
     */
    private static void dropHeadSegment(List<String> out) {
        int start = -1;

        for (int i = 0; i < out.size(); i++) {
            if (out.get(i).startsWith("#EXTINF")) {
                start = i > 0 && out.get(i - 1).startsWith("#EXT-X-PROGRAM-DATE-TIME") ? i - 1 : i;
                break;
            }
        }

        if (start == -1) return;

        //The segment ends at its uri, the first line that is no tag after its EXTINF
        int end = out.size() - 1;

        for (int i = start + 1; i < out.size(); i++) {
            String line = out.get(i);

            if (!line.isEmpty() && !line.startsWith("#")) {
                end = i;
                break;
            }
        }

        out.subList(start, end + 1).clear();
    }

    private static String[] getLiveSegment(String playlistUrl) {
        synchronized (LIVE_SEGMENTS) {
            return LIVE_SEGMENTS.get(playlistUrl);
        }
    }

    /**
     * Builds the freeze frame playlist: the original's playlist level header tags followed by the
     * last live segment, repeated on every refresh. The advancing media sequence keeps the player
     * polling while the repeated segment leaves the decoder with already played content, so the
     * picture freezes until the original playlist serves live content again.
     * The single segment takes the number of the window's last segment: during a break Twitch
     * can keep the media sequence and grow the window instead, and a freeze numbered from the
     * window start would then never change, so the player reports it stuck and gets reset,
     * replaying the frozen segment every few seconds.
     */
    private static byte[] freezePlaylist(String[] lines, String[] liveSegment, int windowSegments) {
        List<String> out = new ArrayList<>(FREEZE_HEADER_TAGS.length + 4);
        boolean endList = false;

        out.add("#EXTM3U");

        for (String line : lines) {
            String trimmed = line.trim();

            if (trimmed.equals(END_LIST_TAG)) endList = true;

            for (String tag : FREEZE_HEADER_TAGS) {
                if (trimmed.startsWith(tag)) {
                    out.add(trimmed);
                    break;
                }
            }
        }

        if (windowSegments > 1) bumpMediaSequence(out, windowSegments - 1);

        out.add(liveSegment[0]);
        out.add(liveSegment[1]);

        //The stream ended during the break: keep the end mark so the player ends normally
        //instead of waiting on the freeze for live content that will never come
        if (endList) out.add(END_LIST_TAG);

        return joinLines(out);
    }

    /**
     * A segment is ad content when inside an ad region, or when it carries one of the ad
     * markers in its url or title.
     */
    private static boolean isAdSegment(String extInfLine, String uriLine, boolean inAdRegion) {
        if (inAdRegion) return true;

        if (uriLine.contains(MARKER_LEGACY_AD_URL)) return true;

        return segmentTitleIs(extInfLine, MARKER_AD_TITLE);
    }

    /**
     * Whether the EXTINF line's title (the text after the comma) is or starts with the given
     * ad title... when checking for the live title it must match exactly, for ad titles a
     * prefix match covers the "Amazon|<creative id>" format.
     */
    private static boolean segmentTitleIs(String extInfLine, String title) {
        int titleIndex = extInfLine.indexOf(',');
        if (titleIndex < 0) return false;

        String segmentTitle = extInfLine.substring(titleIndex + 1).trim();

        return title.equals(LIVE_SEGMENT_TITLE) ? segmentTitle.equals(title) : segmentTitle.startsWith(title);
    }

    /**
     * Finds the line index of the segment uri that follows an EXTINF tag, skipping the comment
     * lines (PROGRAM-DATE-TIME, BYTERANGE and etc) in between. Returns -1 when there is none.
     */
    private static int findSegmentUri(String[] lines, int from) {
        for (int i = from; i < lines.length; i++) {
            String line = lines[i].trim();

            if (line.startsWith("#")) continue;

            return line.isEmpty() ? -1 : i;
        }

        return -1;
    }

    /**
     * String.join needs api 26, the app supports older devices so join manually
     */
    private static byte[] joinLines(List<String> lines) {
        StringBuilder builder = new StringBuilder(lines.size() * 32);

        for (String line : lines) {
            builder.append(line).append('\n');
        }

        return builder.toString().getBytes(StandardCharsets.UTF_8);
    }

    /**
     * Segments dropped from the head of the window shift the playlist's first segment, the media
     * sequence must follow so the player's segment indexing stays consistent across refreshes.
     */
    private static void bumpMediaSequence(List<String> lines, int removedAtHead) {
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);

            if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
                try {
                    long sequence = Long.parseLong(line.substring(line.indexOf(':') + 1).trim());

                    lines.set(i, "#EXT-X-MEDIA-SEQUENCE:" + (sequence + removedAtHead));
                } catch (NumberFormatException e) {
                    Log.e(TAG, "invalid media sequence line " + line);
                }

                return;
            }
        }
    }
}
