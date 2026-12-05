package com.fgl27.twitch.DataSource;

import android.net.Uri;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * Fixture checks for AdPlaylistFilter: ad stripping, media sequence handling and the freeze
 * frame served when a whole window turns into ad content. The playlists mirror the structure
 * of real Twitch SSAI playlists (stitched-ad DATERANGE, Amazon|<creative id> titles, live
 * titles, SCTE-less signalling).
 */
public final class AdPlaylistFilterTest {
    private static int checks;

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
        checks++;
    }

    private static byte[] filter(String url, String playlist) throws Exception {
        return AdPlaylistFilter.readAndFilter(Uri.parse(url), new ByteArrayInputStream(playlist.getBytes(StandardCharsets.UTF_8)));
    }

    private static byte[] filterAt(String url, String playlist, long now) throws Exception {
        return AdPlaylistFilter.readAndFilter(Uri.parse(url), new ByteArrayInputStream(playlist.getBytes(StandardCharsets.UTF_8)), now);
    }

    private static String s(byte[] b) {
        return new String(b, StandardCharsets.UTF_8);
    }

    private static long mediaSequence(String playlist) {
        for (String l : playlist.split("\n")) {
            if (l.startsWith("#EXT-X-MEDIA-SEQUENCE:")) return Long.parseLong(l.substring(l.indexOf(':') + 1).trim());
        }
        return -1;
    }

    private static boolean hasAdSegment(String playlist) {
        for (String l : playlist.split("\n")) {
            if (l.startsWith("#EXTINF") && l.contains("Amazon")) return true;
        }
        return false;
    }

    private static String segments(String... uris) {
        StringBuilder b = new StringBuilder();
        for (String uri : uris) b.append("#EXTINF:2.000,").append(uri.startsWith("ad_") ? "Amazon|2474283100494" : "live").append('\n').append("https://cdn.hls.ttvnw.net/v1/segment/").append(uri).append(".ts\n");
        return b.toString();
    }

    //Twitch's date of a moment offsetMs after 07:00:00, written the way its playlists do
    private static String date(long offsetMs) {
        long seconds = 7 * 3600 + offsetMs / 1000;
        return "2026-10-24T" + String.format("%02d:%02d:%02d", seconds / 3600, (seconds / 60) % 60, seconds % 60) + "." + String.format("%03d", offsetMs % 1000) + "Z";
    }

    //Two second segments, each dated at its start, the first one offsetMs after 07:00:00
    private static String datedSegments(long offsetMs, String... uris) {
        StringBuilder b = new StringBuilder();
        for (String uri : uris) {
            b.append("#EXT-X-PROGRAM-DATE-TIME:").append(date(offsetMs)).append('\n');
            b.append("#EXTINF:2.000,").append(uri.startsWith("ad_") ? "Amazon|2474283100494" : "live").append('\n');
            b.append("https://cdn.hls.ttvnw.net/v1/segment/").append(uri).append(".ts\n");
            offsetMs += 2000;
        }
        return b.toString();
    }

    //The stitched ad marker of the ad at a position of its pod, starting offsetMs after 07:00:00
    private static String adMarker(int position, long offsetMs, String extraAttributes) {
        return "#EXT-X-DATERANGE:ID=\"stitched-ad-" + position + "\",CLASS=\"twitch-stitched-ad\",START-DATE=\"" + date(offsetMs) + "\",DURATION=30.235,X-TV-TWITCH-AD-ROLL-TYPE=\"MIDROLL\",X-TV-TWITCH-AD-POD-POSITION=" + position + (extraAttributes.isEmpty() ? "" : "," + extraAttributes) + "\n";
    }

    private static final String LIVE_HEADER =
        "#EXTM3U\n" +
        "#EXT-X-VERSION:3\n" +
        "#EXT-X-TARGETDURATION:6\n" +
        "#EXT-X-MEDIA-SEQUENCE:3400\n" +
        "#EXT-X-TWITCH-LIVE-SEQUENCE:3400\n" +
        "#EXT-X-DATERANGE:ID=\"playlist-creation-1\",CLASS=\"timestamp\",START-DATE=\"2026-10-24T06:42:20.056Z\",END-ON-NEXT=YES,X-SERVER-TIME=\"1792824140.06\"\n" +
        "#EXT-X-DATERANGE:ID=\"source-1\",CLASS=\"twitch-stream-source\",START-DATE=\"2026-10-24T06:41:48.153Z\",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE=\"live\"\n";

    private static final String STITCHED_AD_DATERANGE =
        "#EXT-X-DATERANGE:ID=\"stitched-ad-1\",CLASS=\"twitch-stitched-ad\",START-DATE=\"2026-10-24T06:50:37.698Z\",DURATION=30.235,X-TV-TWITCH-AD-ROLL-TYPE=\"MIDROLL\",X-TV-TWITCH-AD-CREATIVE-ID=\"2474283100494\"\n";

    private static final String AD_SOURCE_DATERANGE =
        "#EXT-X-DATERANGE:ID=\"source-2\",CLASS=\"twitch-stream-source\",START-DATE=\"2026-10-24T06:50:37.698Z\",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE=\"Amazon|2474283100494\"\n";

    public static void main(String[] args) throws Exception {
        String url = "https://euw11.playlist.ttvnw.net/v1/playlist/testvariant.m3u8";

        String live = LIVE_HEADER + segments("live_0", "live_1", "live_2", "live_3");
        String allAds = "#EXTM3U\n" +
            "#EXT-X-VERSION:3\n" +
            "#EXT-X-TARGETDURATION:5\n" +
            "#EXT-X-MEDIA-SEQUENCE:3404\n" +
            STITCHED_AD_DATERANGE +
            AD_SOURCE_DATERANGE +
            "#EXT-X-DISCONTINUITY\n" +
            segments("ad_0", "ad_1", "ad_2") +
            "#EXT-X-TWITCH-PREFETCH:https://cdn.hls.ttvnw.net/v1/segment/ad_3.ts\n";
        String tailAds = LIVE_HEADER + segments("live_0", "live_1") + "#EXT-X-DISCONTINUITY\n" + STITCHED_AD_DATERANGE + AD_SOURCE_DATERANGE + segments("ad_0", "ad_1");
        String headAds = "#EXTM3U\n" +
            "#EXT-X-VERSION:3\n" +
            "#EXT-X-TARGETDURATION:6\n" +
            "#EXT-X-MEDIA-SEQUENCE:3400\n" +
            STITCHED_AD_DATERANGE +
            AD_SOURCE_DATERANGE +
            segments("ad_0", "ad_1") +
            "#EXT-X-DISCONTINUITY\n" +
            "#EXT-X-DATERANGE:ID=\"source-3\",CLASS=\"twitch-stream-source\",START-DATE=\"2026-10-24T06:52:00.000Z\",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE=\"live\"\n" +
            segments("live_0", "live_1");

        //A clean playlist passes through untouched
        byte[] r = filter(url, live);
        check(r != null && Arrays.equals(r, live.getBytes(StandardCharsets.UTF_8)), "clean playlist served unchanged");
        check(!AdPlaylistFilter.isAdFreezeActive(), "no freeze reported before one is served");

        //The whole window is ad content and live content was seen before: freeze on the last
        //live segment instead of playing the ad
        r = filter(url, allAds);
        String frozen = s(r);
        check(!Arrays.equals(r, allAds.getBytes(StandardCharsets.UTF_8)), "all-ads playlist replaced by a freeze frame");
        check(frozen.startsWith("#EXTM3U"), "freeze frame starts with EXTM3U");
        check(frozen.contains("#EXT-X-TARGETDURATION:"), "freeze frame carries TARGETDURATION");
        check(frozen.contains("#EXT-X-MEDIA-SEQUENCE:"), "freeze frame carries MEDIA-SEQUENCE");
        check(mediaSequence(frozen) == 3406, "freeze frame takes the number of the window's last segment");
        check(!hasAdSegment(frozen) && !frozen.contains("stitched") && !frozen.contains("ad_"), "freeze frame has no ad content");
        check(frozen.contains("https://cdn.hls.ttvnw.net/v1/segment/live_3.ts"), "freeze frame loops the last live segment");
        check(frozen.indexOf("live_3.ts") == frozen.lastIndexOf("live_3.ts"), "freeze frame holds a single segment");

        //The freeze holds across refreshes of the all-ads window
        r = filter(url, allAds);
        check(s(r).contains("live_3.ts") && !hasAdSegment(s(r)), "freeze frame stable across refreshes");
        check(!frozen.contains("#EXT-X-ENDLIST"), "freeze frame of a live window has no end mark");

        //Twitch can keep the media sequence during a break and grow the window instead; the freeze
        //must still change, or the player reports its playlist stuck and replays the frozen segment
        String grownAds = allAds.replace("#EXT-X-TWITCH-PREFETCH:", segments("ad_3") + "#EXT-X-TWITCH-PREFETCH:");
        String grown = s(filter(url, grownAds));
        check(mediaSequence(grown) == 3407, "freeze frame advances when the window grows under the same media sequence");
        check(grown.contains("live_3.ts") && !hasAdSegment(grown), "grown window still freezes on the last live segment");

        //While a freeze is served, player failures are the ad break and not a dead stream
        long now = System.currentTimeMillis();
        check(AdPlaylistFilter.isAdFreezeActive(), "freeze reported active while it is served");
        check(AdPlaylistFilter.isAdFreezeActive(now + AdPlaylistFilter.FREEZE_ACTIVE_MS / 2), "freeze still active between refreshes");
        check(!AdPlaylistFilter.isAdFreezeActive(now + AdPlaylistFilter.FREEZE_ACTIVE_MS + 1000), "freeze over once no freeze frame is served");

        //A freeze longer than any ad break stops excusing failures, so a stream that never comes
        //back is still declared ended; a later freeze (new break) is excused again
        long start = now + 10 * AdPlaylistFilter.FREEZE_ACTIVE_MS;
        long t = start;
        for (; t <= start + AdPlaylistFilter.FREEZE_EXCUSE_MAX_MS; t += 2000) AdPlaylistFilter.onFreezeServed(t);
        check(AdPlaylistFilter.isAdFreezeActive(start + AdPlaylistFilter.FREEZE_EXCUSE_MAX_MS), "long freeze excused up to the limit");
        AdPlaylistFilter.onFreezeServed(t);
        check(!AdPlaylistFilter.isAdFreezeActive(t), "freeze past the limit no longer excused");
        long nextBreak = t + AdPlaylistFilter.FREEZE_ACTIVE_MS + 1000;
        AdPlaylistFilter.onFreezeServed(nextBreak);
        check(AdPlaylistFilter.isAdFreezeActive(nextBreak), "a new freeze after a gap is excused again");

        //The stream ends during the break: the end mark survives the freeze so the player ends
        //normally instead of waiting for live content that never comes
        r = filter(url, allAds + "#EXT-X-ENDLIST\n");
        String frozenEnd = s(r);
        check(frozenEnd.contains("live_3.ts") && !hasAdSegment(frozenEnd), "ended all-ads window still frozen on live content");
        check(frozenEnd.trim().endsWith("#EXT-X-ENDLIST"), "freeze frame keeps the end mark, after the segment");

        //An all-ads window with no live segment ever seen (a preroll on a brand new session)
        //fails open: there is nothing to freeze on and an empty playlist would stall the player
        String freshUrl = "https://euw13.playlist.ttvnw.net/v1/playlist/fresh.m3u8";
        String freshPath = Uri.parse(freshUrl).getPath();
        String mainPath = Uri.parse(url).getPath();
        r = filter(freshUrl, allAds);
        check(r != null && Arrays.equals(r, allAds.getBytes(StandardCharsets.UTF_8)), "preroll on an unknown playlist fails open");

        //That preroll holds its playlist so the player pauses on it instead of playing the ad; a
        //midroll freeze is a hold but not a preroll (the player is dry, it pauses by itself)
        check(AdPlaylistFilter.isAdHoldActive(freshPath), "preroll holds its playlist");
        check(AdPlaylistFilter.isAdPrerollActive(freshPath), "preroll hold is reported as a preroll");
        check(AdPlaylistFilter.isAdHoldActive(mainPath) && !AdPlaylistFilter.isAdPrerollActive(mainPath), "midroll freeze is not a preroll");
        check(!AdPlaylistFilter.isAdPrerollActive(freshPath, System.currentTimeMillis() + AdPlaylistFilter.FREEZE_ACTIVE_MS + 1000), "a preroll hold not served for a while is over");
        check(!AdPlaylistFilter.isAdPrerollActive(null), "no playlist, no preroll");

        //Once live content follows the preroll, the hold ends and the player restarts at the live edge
        filter(freshUrl, headAds);
        check(!AdPlaylistFilter.isAdHoldActive(freshPath) && !AdPlaylistFilter.isAdPrerollActive(freshPath), "live content after the preroll ends its hold");

        //Ads at the tail of the window are stripped, live content is kept. Such a window ends in
        //ads, so it slides from then on (see the slide checks below): its oldest live segment goes
        //at once, the newest stays
        r = filter(url, tailAds);
        String stripped = s(r);
        check(!hasAdSegment(stripped) && !stripped.contains("ad_"), "tail ad segments removed");
        check(!stripped.contains("live_0") && stripped.contains("live_1"), "tail ads: the oldest live segment slides out, the newest stays");
        check(mediaSequence(stripped) == 3401, "media sequence follows the slide");
        check(!stripped.contains("#EXT-X-DISCONTINUITY\n#EXT-X-DISCONTINUITY"), "no doubled discontinuities");

        //Ads at the head shift the window, the media sequence must follow
        r = filter(url, headAds);
        stripped = s(r);
        check(!hasAdSegment(stripped), "head ad segments removed");
        check(stripped.contains("live_0") && stripped.contains("live_1"), "live segments kept after head ads");
        check(mediaSequence(stripped) == 3402, "media sequence bumped by the segments removed at the head");

        //After the break live content is served again
        r = filter(url, live);
        check(r != null && Arrays.equals(r, live.getBytes(StandardCharsets.UTF_8)), "live content served again once the break is over");

        //The live edge hold: a window ending in ads (stripped or frozen) holds the player's live
        //edge, per playlist path, until that playlist serves live content at its end again
        String holdUrl = "https://euw14.playlist.ttvnw.net/v1/playlist/holdvariant.m3u8";
        String holdPath = Uri.parse(holdUrl).getPath();
        final int[] holdChanges = {0};
        AdPlaylistFilter.setAdHoldListener(() -> holdChanges[0]++);

        filter(holdUrl, live);
        check(!AdPlaylistFilter.isAdHoldActive(holdPath) && holdChanges[0] == 0, "clean playlist: no hold");
        filter(holdUrl, tailAds);
        check(AdPlaylistFilter.isAdHoldActive(holdPath), "ads at the window end hold the live edge");
        check(holdChanges[0] == 1, "the hold start is notified");
        filter(holdUrl, allAds);
        check(AdPlaylistFilter.isAdHoldActive(holdPath) && holdChanges[0] == 1, "the freeze frame keeps the same hold, no new notification");
        filter("https://euw15.playlist.ttvnw.net/v1/playlist/otherhold.m3u8", live);
        check(AdPlaylistFilter.isAdHoldActive(holdPath) && holdChanges[0] == 1, "another playlist's clean content does not end the hold");
        long holdNow = System.currentTimeMillis();
        check(!AdPlaylistFilter.isAdHoldActive(holdPath, holdNow + AdPlaylistFilter.FREEZE_ACTIVE_MS + 1000), "a hold not served for a while is over");
        check(!AdPlaylistFilter.isAdHoldActive(null), "no playlist, no hold");
        filter(holdUrl, headAds);
        check(!AdPlaylistFilter.isAdHoldActive(holdPath), "live content at the window end releases the hold");
        check(holdChanges[0] == 2, "the hold end is notified");
        filter(holdUrl, tailAds);
        filter(holdUrl, live);
        check(!AdPlaylistFilter.isAdHoldActive(holdPath) && holdChanges[0] == 4, "a clean playlist also releases a hold, both notified");
        AdPlaylistFilter.setAdHoldListener(null);

        //A pure SCTE-35 bracket pod (CUE-OUT/CUE-IN without any stitched DATERANGE) is stripped
        //like a stitched pod, not passed through as clean; its own url so the LIVE_SEGMENTS
        //state of the freeze tests above stays untouched
        String cueUrl = "https://euw12.playlist.ttvnw.net/v1/playlist/cuevariant.m3u8";
        String cueAds = LIVE_HEADER +
            segments("live_0") +
            "#EXT-X-CUE-OUT:30\n" +
            segments("ad_0", "ad_1") +
            "#EXT-X-CUE-IN\n" +
            segments("live_1", "live_2");
        r = filter(cueUrl, cueAds);
        String cueFiltered = s(r);
        check(r != null, "pure CUE-OUT pod is filtered");
        check(!hasAdSegment(cueFiltered) && !cueFiltered.contains("ad_0"), "CUE-OUT pod segments removed");
        check(!cueFiltered.contains("#EXT-X-CUE-OUT") && !cueFiltered.contains("#EXT-X-CUE-IN"), "CUE bracket tags dropped");
        check(cueFiltered.contains("live_0") && cueFiltered.contains("live_1"), "live content around the pod kept");

        //Escape reload requests, on a fake clock far past the real time the checks above used, so
        //their reload cooldown is long over
        String reloadUrl = "https://euw16.playlist.ttvnw.net/v1/playlist/reloadvariant.m3u8";
        final int[] reloads = {0};
        AdPlaylistFilter.setAdReloadListener(() -> reloads[0]++);
        long clock = System.currentTimeMillis() + 3600000;

        //(a) Leftover ads at the head of the window with live content after them are the end of a
        //break that is already over: never a reload, however long they stay in the window
        for (long at = clock; at <= clock + 40000; at += 2000) filterAt(reloadUrl, headAds, at);
        check(reloads[0] == 0, "leftover head ads with live content at the tail never request a reload");

        //(b) Ads at the tail hold the live edge: a reload at once (the web side only probes new
        //sessions on it and keeps an ad free one for the freeze), then again only after the cooldown
        clock += 60000;
        filterAt(reloadUrl, tailAds, clock);
        check(reloads[0] == 1, "tail ads request a reload at once");
        filterAt(reloadUrl, tailAds, clock + 2000);
        check(reloads[0] == 1, "no new reload within the cooldown");
        filterAt(reloadUrl, tailAds, clock + 16000);
        check(reloads[0] == 2, "tail ads still there after the cooldown request another reload");

        //(c) An all-ads window too, same cooldown
        filterAt(reloadUrl, allAds, clock + 18000);
        check(reloads[0] == 2, "all-ads window within the cooldown requests nothing more");
        filterAt(reloadUrl, allAds, clock + 33000);
        check(reloads[0] == 3, "all-ads window requests again after the cooldown");

        //A clean window starts the cooldown over: the next break asks at once. On a playlist of
        //its own, nothing of an earlier window lingers there
        String resetUrl = "https://reset.playlist.ttvnw.net/v1/playlist/resetvariant.m3u8";
        filterAt(resetUrl, tailAds, clock + 50000);
        check(reloads[0] == 4, "tail ads on a new playlist request at once");
        r = filterAt(resetUrl, LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3402") + segments("live_2", "live_3", "live_4", "live_5"), clock + 52000);
        check(r != null && mediaSequence(s(r)) == 3402 && s(r).contains("live_2.ts"), "the window that moved past the break is served as it came");
        filterAt(resetUrl, LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3404") + segments("live_4", "live_5") + "#EXT-X-DISCONTINUITY\n" + STITCHED_AD_DATERANGE + AD_SOURCE_DATERANGE + segments("ad_0", "ad_1"), clock + 55000);
        check(reloads[0] == 5, "a new break right after a clean window requests at once");

        //The cooldown belongs to one playlist each: a preview's ads neither use up the cooldown
        //of the stream being watched nor ask for a reload for it
        clock += 120000;
        filterAt(reloadUrl, tailAds, clock);
        check(reloads[0] == 6, "the watched playlist requests on tail ads");
        String previewUrl = "https://euw19.playlist.ttvnw.net/v1/playlist/previewvariant.m3u8";
        filterAt(previewUrl, allAds, clock + 2000);
        check(reloads[0] == 7, "another playlist with all ads requests on its own");
        filterAt(previewUrl, allAds, clock + 9000);
        check(reloads[0] == 7, "that playlist has a cooldown of its own");
        filterAt(reloadUrl, tailAds, clock + 16500);
        check(reloads[0] == 8, "the watched playlist keeps its own cooldown");
        filterAt(previewUrl, headAds, clock + 17000);
        filterAt(previewUrl, live, clock + 18000);
        check(reloads[0] == 8, "a preview's leftover ads request nothing");

        //(e) How long a break lasts, for the seconds left of the hold label (see
        //getAdBreakRemainingMs): the dates of its marker and of the window tell it. Every segment
        //of these windows is dated, as on Twitch; the dates count from 07:00:00 and the clock
        //from the window's end. The marker alone is no ad content: a clean window, no reload
        String markerUrl = "https://euw20.playlist.ttvnw.net/v1/playlist/markervariant.m3u8";
        String markerPath = Uri.parse(markerUrl).getPath();
        String markerHeader = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3450");
        String markerOnly = markerHeader + datedSegments(0, "live_0", "live_1", "live_2", "live_3") + adMarker(0, 8000, "X-TV-TWITCH-AD-POD-FILLED-DURATION=\"90\"");

        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock) < 0, "no length known before a break was seen");
        clock += 60000;
        r = filterAt(markerUrl, markerOnly, clock);
        check(r != null && Arrays.equals(r, markerOnly.getBytes(StandardCharsets.UTF_8)) && reloads[0] == 8, "a window holding the ad marker alone is served as it came and requests nothing");
        check(!AdPlaylistFilter.isAdHoldActive(markerPath, clock), "and is not held");
        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock) == 90000, "the marker declares the length of the break: 90 s ahead of the window's end");
        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock + 5000) == 85000, "the seconds left count down with the clock");

        //Two passes often fall on the same segment: the same window end is no new piece of time
        filterAt(markerUrl, markerOnly, clock + 2000);
        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock + 7000) == 83000, "a pass that dates the same window end does not set the seconds back");

        //The ad segments arrived: a hold like any other, and the dates of the ads date the window
        String adsArrived = markerHeader.replace("3450", "3452") + datedSegments(4000, "live_2", "live_3") + "#EXT-X-DISCONTINUITY\n" + AD_SOURCE_DATERANGE + datedSegments(8000, "ad_0", "ad_1");
        r = filterAt(markerUrl, adsArrived, clock + 4000);
        check(AdPlaylistFilter.isAdHoldActive(markerPath, clock + 4000), "with its ad segments the break holds the playlist");
        check(!Arrays.equals(r, adsArrived.getBytes(StandardCharsets.UTF_8)) && !hasAdSegment(s(r)), "and its ads are stripped as usual");
        check(reloads[0] == 9, "ads at the window end request a reload at once");
        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock + 4000) == 86000, "a window dated by its ads goes on counting, with no marker left in it");

        //The window all ads, Twitch pins its sequence and appends; the dates follow real time
        String frozenAds = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:3452\n" + datedSegments(14000, "ad_0", "ad_1", "ad_2", "ad_3", "ad_4");
        r = filterAt(markerUrl, frozenAds, clock + 16000);
        check(s(r).contains("live_3.ts") && !hasAdSegment(s(r)), "the all-ads window still freezes on the last live segment");
        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock + 16000) == 74000, "the frozen window is dated by its last ad segment");
        check(reloads[0] == 9, "an all-ads window within the cooldown requests nothing more");

        //A later ad of the pod only dates its own end, the pod length belongs to its first ad
        String allAdHeader = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:3460\n";
        String laterAdUrl = "https://euw25.playlist.ttvnw.net/v1/playlist/latervariant.m3u8";
        String laterAdPath = Uri.parse(laterAdUrl).getPath();
        String laterAd = allAdHeader + adMarker(2, 38000, "X-TV-TWITCH-AD-POD-FILLED-DURATION=\"90\"") + datedSegments(38000, "ad_2", "ad_3");
        r = filterAt(laterAdUrl, laterAd, clock + 20000);
        check(r != null && Arrays.equals(r, laterAd.getBytes(StandardCharsets.UTF_8)) && reloads[0] == 10, "nothing live was seen for it, the preroll is served as it came and requests a reload");
        check(AdPlaylistFilter.getAdBreakRemainingMs(laterAdPath, clock + 20000) == 26235, "a session opened mid break only knows the end of the ad it was handed, 30.235 s from its start");

        String firstAdUrl = "https://euw26.playlist.ttvnw.net/v1/playlist/firstvariant.m3u8";
        String firstAdPath = Uri.parse(firstAdUrl).getPath();
        r = filterAt(firstAdUrl, allAdHeader + adMarker(0, 38000, "X-TV-TWITCH-AD-POD-FILLED-DURATION=\"90\"") + datedSegments(38000, "ad_2", "ad_3"), clock + 22000);
        check(reloads[0] == 11, "a preroll on another playlist requests too");
        check(AdPlaylistFilter.getAdBreakRemainingMs(firstAdPath, clock + 22000) == 86000, "the same window declared as its pod's first ad knows the whole pod, 90 s from its start");
        check(AdPlaylistFilter.getAdBreakRemainingMs(firstAdPath, clock + 22000 + 6000) == 80000, "and counts on from there");

        //No pod length and no position: the ad dates itself, an offset instead of Z and no
        //fraction parse just the same
        String ownAdUrl = "https://euw27.playlist.ttvnw.net/v1/playlist/ownadvariant.m3u8";
        String ownAdPath = Uri.parse(ownAdUrl).getPath();
        String ownAd = markerOnly.replace("X-TV-TWITCH-AD-POD-POSITION=0,", "").replace(",X-TV-TWITCH-AD-POD-FILLED-DURATION=\"90\"", "").replace("T07:00:08.000Z", "T07:00:08+00:00");
        r = filterAt(ownAdUrl, ownAd, clock + 30000);
        check(r != null && Arrays.equals(r, ownAd.getBytes(StandardCharsets.UTF_8)) && reloads[0] == 11, "a marker without a pod length is served as it came too");
        check(AdPlaylistFilter.getAdBreakRemainingMs(ownAdPath, clock + 30000) == 30235, "and tells the length of its own ad only");
        check(AdPlaylistFilter.getAdBreakRemainingMs(ownAdPath, clock + 30000 + 16000) < 0, "a window no pass dated lately tells nothing");

        //The break is over while its marker outlives it in the window: a clean window
        String afterUrl = "https://euw28.playlist.ttvnw.net/v1/playlist/aftervariant.m3u8";
        String afterPath = Uri.parse(afterUrl).getPath();
        String afterBreak = markerHeader.replace("3450", "3470") + adMarker(0, 30000, "X-TV-TWITCH-AD-POD-FILLED-DURATION=\"30\"") + datedSegments(60000, "live_0", "live_1", "live_2");
        r = filterAt(afterUrl, afterBreak, clock + 60000);
        check(r != null && Arrays.equals(r, afterBreak.getBytes(StandardCharsets.UTF_8)) && reloads[0] == 11, "a window whose marker outlived its break is served as it came and requests nothing");
        check(AdPlaylistFilter.getAdBreakRemainingMs(afterPath, clock + 60000) == 0, "a break its window moved past has nothing left, marker left over or not");

        //No dates in the window at all
        String plainUrl = "https://euw29.playlist.ttvnw.net/v1/playlist/plainvariant.m3u8";
        String plainPath = Uri.parse(plainUrl).getPath();
        String plainMarker = LIVE_HEADER + segments("live_0", "live_1") + STITCHED_AD_DATERANGE;
        r = filterAt(plainUrl, plainMarker, clock + 80000);
        check(r != null && Arrays.equals(r, plainMarker.getBytes(StandardCharsets.UTF_8)) && reloads[0] == 11, "an undated window is served as it came");
        check(AdPlaylistFilter.getAdBreakRemainingMs(plainPath, clock + 80000) < 0, "without dates the seconds left stay unknown");

        //The window moved past the end Twitch declared while leftover ads are still in it: over
        r = filterAt(markerUrl, markerHeader.replace("3450", "3500") + "#EXT-X-DISCONTINUITY\n" + datedSegments(100000, "ad_0") + "#EXT-X-DISCONTINUITY\n" + datedSegments(102000, "live_0", "live_1"), clock + 100000);
        check(!hasAdSegment(s(r)) && AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock + 100000) == 0, "a break its window moved past has nothing left, ads left over or not");

        //A clean window forgets the break
        r = filterAt(markerUrl, markerHeader.replace("3450", "3500") + datedSegments(120000, "live_0", "live_1"), clock + 120000);
        check(AdPlaylistFilter.getAdBreakRemainingMs(markerPath, clock + 120000) < 0, "a clean window forgets the break");
        AdPlaylistFilter.setAdReloadListener(null);

        //A window whose live edge a break holds slides on its own. Once ads hold the edge no live
        //segment arrives; while Twitch leaves the window head alone the stripped window is the
        //same at every refresh and the player would report its playlist stuck and reset, although
        //it still has stream buffered. On a fake clock, six live segments of two seconds and ads
        //at the end
        String slideUrl = "https://euw17.playlist.ttvnw.net/v1/playlist/slidevariant.m3u8";
        String slidePath = Uri.parse(slideUrl).getPath();
        String slideAds = "#EXT-X-DISCONTINUITY\n" + STITCHED_AD_DATERANGE + AD_SOURCE_DATERANGE + segments("ad_0", "ad_1");
        String heldWindow = LIVE_HEADER + segments("s0", "s1", "s2", "s3", "s4", "s5") + slideAds;
        long slideClock = System.currentTimeMillis() + 7200000;

        //The edge freezes: the window moves at once, the last change the player saw is a segment
        //old already by then
        r = filterAt(slideUrl, heldWindow, slideClock);
        String slidWindow = s(r);
        check(!hasAdSegment(slidWindow) && !slidWindow.contains("s0.ts") && slidWindow.contains("s1.ts") && slidWindow.contains("s5.ts"), "a held window slides at once, its oldest live segment goes");
        check(mediaSequence(slidWindow) == 3401, "the slide moves the media sequence along");
        check(AdPlaylistFilter.isAdHoldActive(slidePath), "the sliding window still holds the live edge");
        check(AdPlaylistFilter.getResumeOffsetMs(slidePath, slideClock) == 10000, "resume offset counts from the window the player was served");

        //Then at the window's own pace, one segment per segment duration, and never back
        r = filterAt(slideUrl, heldWindow, slideClock + 1000);
        check(mediaSequence(s(r)) == 3401 && s(r).contains("s1.ts"), "a refresh too soon slides nothing more");
        r = filterAt(slideUrl, heldWindow, slideClock + 2000);
        check(mediaSequence(s(r)) == 3402 && !s(r).contains("s1.ts") && s(r).contains("s2.ts"), "the window slides on at its own pace");
        r = filterAt(slideUrl, heldWindow, slideClock + 7000);
        check(mediaSequence(s(r)) == 3404 && !s(r).contains("s3.ts") && s(r).contains("s4.ts"), "a late refresh catches up with the pace");
        r = filterAt(slideUrl, heldWindow, slideClock + 60000);
        check(mediaSequence(s(r)) == 3405 && !s(r).contains("s4.ts") && s(r).contains("s5.ts"), "the newest live segment stays, the slide stops there");
        check(AdPlaylistFilter.getResumeOffsetMs(slidePath, slideClock + 60000) == 2000, "resume offset ends up right behind the newest live segment, where the live content past the ads starts");

        //A slid out segment takes its own program date time with it, the playlist level tags stay
        String datedUrl = "https://euw18.playlist.ttvnw.net/v1/playlist/datedvariant.m3u8";
        String datedWindow = LIVE_HEADER +
            "#EXT-X-PROGRAM-DATE-TIME:2026-10-24T06:50:00.000Z\n#EXTINF:2.000,live\nhttps://cdn.hls.ttvnw.net/v1/segment/d0.ts\n" +
            "#EXT-X-PROGRAM-DATE-TIME:2026-10-24T06:50:02.000Z\n#EXTINF:2.000,live\nhttps://cdn.hls.ttvnw.net/v1/segment/d1.ts\n" +
            "#EXT-X-PROGRAM-DATE-TIME:2026-10-24T06:50:04.000Z\n#EXTINF:2.000,live\nhttps://cdn.hls.ttvnw.net/v1/segment/d2.ts\n" +
            slideAds;
        r = filterAt(datedUrl, datedWindow, slideClock);
        String dated = s(r);
        check(!dated.contains("d0.ts") && !dated.contains("T06:50:00.000Z"), "the oldest segment leaves with its program date time");
        check(dated.contains("d1.ts") && dated.contains("T06:50:02.000Z") && dated.contains("d2.ts"), "the next segments keep theirs");
        check(dated.contains("playlist-creation-1") && dated.contains("#EXT-X-TARGETDURATION:6"), "the playlist level tags stay");
        check(AdPlaylistFilter.getResumeOffsetMs(Uri.parse(datedUrl).getPath(), slideClock) == 4000, "resume offset after a slide lands on the first live segment past the ads");

        //A window Twitch slides by itself needs no help. The segments the slide took off stay out
        //though: the player numbers its segments from the media sequence and only takes a playlist
        //newer than the one it has, a taken off segment coming back would move every number back
        String twitchSlid = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3401") + segments("s1", "s2", "s3", "s4", "s5") + slideAds;
        r = filterAt(slideUrl, twitchSlid, slideClock + 61000);
        check(mediaSequence(s(r)) == 3405 && !s(r).contains("s1.ts") && s(r).contains("s5.ts"), "a window Twitch slid by itself brings no taken off segment back, the numbers stay");

        //Live content back at the end: the window moves on its own again and the hold ends. The
        //first new segment comes on the numbers the player already has, one more than before
        String over = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3401") +
            segments("s1", "s2", "s3", "s4", "s5") +
            slideAds +
            "#EXT-X-DISCONTINUITY\n" +
            segments("s6");
        r = filterAt(slideUrl, over, slideClock + 62000);
        check(s(r).contains("s5.ts") && s(r).contains("s6.ts") && !hasAdSegment(s(r)), "live content back at the end is served whole");
        check(mediaSequence(s(r)) == 3405, "the same numbers as before the break ended, so the player takes the playlist");
        check(!AdPlaylistFilter.isAdHoldActive(slidePath), "the hold ends with the break");
        r = filterAt(slideUrl, over, slideClock + 64000);
        check(mediaSequence(s(r)) == 3405 && s(r).contains("s6.ts") && !s(r).contains("s4.ts"), "nothing slides once the window ends in live content, the head taken off stays out");

        //Where a player picks up once its hold is over: the first live segment past the ads, so
        //the end of the break is not replayed, counted from the window the player was served
        check(AdPlaylistFilter.getResumeOffsetMs(slidePath, slideClock + 64000) == 2000, "resume offset: the first live segment past the ads");
        check(AdPlaylistFilter.getResumeOffsetMs(slidePath, slideClock + 64000 + AdPlaylistFilter.RESUME_FRESH_MS) == 2000, "resume offset: good for a few refreshes");
        check(AdPlaylistFilter.getResumeOffsetMs(slidePath, slideClock + 64000 + AdPlaylistFilter.RESUME_FRESH_MS + 1) == -1, "resume offset: too old to be trusted");
        check(AdPlaylistFilter.getResumeOffsetMs(null, slideClock) == -1, "resume offset: no playlist, nothing to resume");

        //Every pod is skipped: the offset is all the live content ahead of the last ad, none of
        //the live content past it
        String podsUrl = "https://euw20.playlist.ttvnw.net/v1/playlist/podsvariant.m3u8";
        String twoPods = LIVE_HEADER + segments("live_0") + slideAds + "#EXT-X-DISCONTINUITY\n" + segments("live_1") + slideAds + "#EXT-X-DISCONTINUITY\n" + segments("live_2");
        filterAt(podsUrl, twoPods, slideClock);
        check(AdPlaylistFilter.getResumeOffsetMs(Uri.parse(podsUrl).getPath(), slideClock) == 4000, "resume offset skips every pod, landing on the live content past the last ad");

        String headOnlyUrl = "https://euw21.playlist.ttvnw.net/v1/playlist/headvariant.m3u8";
        filterAt(headOnlyUrl, headAds, slideClock);
        check(AdPlaylistFilter.getResumeOffsetMs(Uri.parse(headOnlyUrl).getPath(), slideClock) == 0, "resume offset: ads at the head only, the window starts on live content");

        //A clean window that still holds the head taken off keeps it out. Once Twitch slid part of
        //it away itself the rest is still taken off, and Twitch's numbers carry the count
        String cleanCarried = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3401") + segments("s1", "s2", "s3", "s4", "s5");
        r = filterAt(slideUrl, cleanCarried, slideClock + 65000);
        check(mediaSequence(s(r)) == 3405 && !s(r).contains("s4.ts") && s(r).contains("s5.ts"), "a clean window keeps the head taken off out");
        check(AdPlaylistFilter.getResumeOffsetMs(slidePath, slideClock + 65000) == -1, "resume offset: a clean window has none");
        r = filterAt(slideUrl, LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3403") + segments("s3", "s4", "s5"), slideClock + 66000);
        check(mediaSequence(s(r)) == 3405 && !s(r).contains("s3.ts") && !s(r).contains("s4.ts") && s(r).contains("s5.ts"), "what Twitch slid away itself is not counted twice");
        r = filterAt(slideUrl, LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3403") + segments("s3", "s4"), slideClock + 67000);
        check(mediaSequence(s(r)) == 3404 && s(r).contains("s4.ts"), "the newest segment is never taken off, an empty playlist would end playback");

        //A window that moved past everything the slide took off is served as it came, and the
        //slide is over
        String cleanPast = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3405") + segments("s5", "s6", "s7");
        r = filterAt(slideUrl, cleanPast, slideClock + 68000);
        check(r != null && Arrays.equals(r, cleanPast.getBytes(StandardCharsets.UTF_8)), "a clean window past the slide is served as it came");

        //A window that starts with ads is past the head the slide took off too
        r = filterAt(slideUrl, heldWindow, slideClock + 69000);
        check(mediaSequence(s(r)) == 3401 && !s(r).contains("s0.ts"), "a new break on the same playlist slides again");
        r = filterAt(slideUrl, "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:3400\n" + segments("ad_0") + "#EXT-X-DISCONTINUITY\n" + segments("s0", "s1"), slideClock + 70000);
        check(mediaSequence(s(r)) == 3401 && s(r).contains("s0.ts") && s(r).contains("s1.ts"), "a window starting with ads has no slide head to take off");

        //The player asks for the segment after the newest one it loaded and resets when a window
        //starts beyond that. Twitch numbers the ads like segments, so live coming back behind them
        //is served on from the newest segment the player has, with one discontinuity in between:
        //a break shorter than the player's buffer plays through without a reload
        String joinUrl = "https://euw22.playlist.ttvnw.net/v1/playlist/joinvariant.m3u8";
        String joinHeader = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3410");
        String adBlock = STITCHED_AD_DATERANGE + AD_SOURCE_DATERANGE + segments("ad_0", "ad_1");
        String liveInit = "#EXT-X-MAP:URI=\"https://cdn.hls.ttvnw.net/v1/segment/liveinit.mp4\"\n";
        long joinClock = System.currentTimeMillis() + 7300000;

        r = filterAt(joinUrl, joinHeader + segments("j0", "j1", "j2", "j3", "j4", "j5") + "#EXT-X-DISCONTINUITY\n" + adBlock, joinClock);
        check(mediaSequence(s(r)) == 3411 && s(r).contains("j5.ts"), "the break starts: ads at the end, the window slides");

        //Twitch numbers j2..j5 3412..3415, the ads 3416 and 3417, the live coming back 3418
        String joinWindow = joinHeader.replace("3410", "3412") +
            segments("j2", "j3", "j4", "j5") +
            "#EXT-X-DISCONTINUITY\n" +
            adBlock +
            "#EXT-X-DATERANGE:ID=\"quartile-1\",CLASS=\"twitch-ad-quartile\",START-DATE=\"2026-10-24T06:52:00.000Z\"\n" +
            "#EXT-X-MAP:URI=\"https://cdn.hls.ttvnw.net/v1/segment/adinit.mp4\"\n" +
            "#EXT-X-DATERANGE:ID=\"source-3\",CLASS=\"twitch-stream-source\",START-DATE=\"2026-10-24T06:52:00.000Z\",END-ON-NEXT=YES,X-TV-TWITCH-STREAM-SOURCE=\"live\"\n" +
            "#EXT-X-DISCONTINUITY\n" +
            liveInit +
            segments("n0");
        r = filterAt(joinUrl, joinWindow, joinClock + 3000);
        String joined = s(r);
        check(mediaSequence(joined) == 3412 && joined.contains("j2.ts") && joined.contains("j5.ts") && joined.contains("n0.ts"), "the live ahead of the ads and the live behind them are served in one window");
        check(
            joined.indexOf("j5.ts") < joined.indexOf("#EXT-X-DISCONTINUITY") && joined.indexOf("#EXT-X-DISCONTINUITY") < joined.indexOf("n0.ts"),
            "a discontinuity marks the jump from the live ahead of the ads to the live behind them"
        );
        check(joined.indexOf("#EXT-X-DISCONTINUITY") == joined.lastIndexOf("#EXT-X-DISCONTINUITY"), "one discontinuity, the doubled tags of the ads are gone");
        check(!joined.contains("adinit.mp4") && joined.contains("liveinit.mp4") && !joined.contains("quartile") && !joined.contains("stitched"), "nothing of the ads is left between the live segments");

        //The live ahead of the ads left the window: the live behind them starts it, on the number
        //the player knows it by (3416), not on Twitch's 3418
        String pastJoin = joinHeader.replace("3410", "3416") + adBlock + "#EXT-X-DISCONTINUITY\n" + liveInit + segments("n0", "n1");
        r = filterAt(joinUrl, pastJoin, joinClock + 5000);
        check(mediaSequence(s(r)) == 3416 && s(r).contains("n0.ts") && s(r).contains("n1.ts"), "the live behind the ads keeps its number once it starts the window");
        check(s(r).indexOf("#EXT-X-DISCONTINUITY") < s(r).indexOf("n0.ts") && !s(r).contains("adinit") && !hasAdSegment(s(r)), "the window starts on a discontinuity, the ads are gone");

        //Twitch drops the ads: clean windows from here on, numbered on from what the player has
        String cleanJoined = joinHeader.replace("3410", "3418") + liveInit + segments("n0", "n1", "n2");
        r = filterAt(joinUrl, cleanJoined, joinClock + 7000);
        check(r != null && mediaSequence(s(r)) == 3416 && s(r).contains("n0.ts") && s(r).contains("n2.ts"), "a clean window after the break goes on with the player's numbers");
        check(s(r).indexOf("#EXT-X-DISCONTINUITY") == -1, "no discontinuity inside what the player already has");
        r = filterAt(joinUrl, joinHeader.replace("3410", "3420") + liveInit + segments("n2", "n3"), joinClock + 9000);
        check(mediaSequence(s(r)) == 3418 && s(r).contains("n3.ts"), "and the window slides on with them");

        //The same after a freeze: the live that comes back is numbered on from before the break
        String backUrl = "https://euw23.playlist.ttvnw.net/v1/playlist/backvariant.m3u8";
        String backHeader = LIVE_HEADER.replace("#EXT-X-MEDIA-SEQUENCE:3400", "#EXT-X-MEDIA-SEQUENCE:3430");
        filterAt(backUrl, backHeader + segments("b0", "b1", "b2") + "#EXT-X-DISCONTINUITY\n" + adBlock, joinClock);
        filterAt(backUrl, backHeader.replace("3430", "3433") + segments("ad_0", "ad_1", "ad_2"), joinClock + 2000);
        //Twitch numbers the ads 3433..3435 and the live coming back 3436; b2 was 3432
        r = filterAt(backUrl, backHeader.replace("3430", "3433") + adBlock + segments("ad_2") + "#EXT-X-DISCONTINUITY\n" + segments("k0"), joinClock + 4000);
        check(mediaSequence(s(r)) == 3433 && s(r).contains("k0.ts") && s(r).indexOf("#EXT-X-DISCONTINUITY") < s(r).indexOf("k0.ts"), "the live coming back after a freeze follows the live from before it");
        r = filterAt(backUrl, backHeader.replace("3430", "3436") + segments("k0", "k1"), joinClock + 6000);
        check(mediaSequence(s(r)) == 3433 && s(r).contains("k1.ts"), "and the clean window after it too");

        //A discontinuity of Twitch's own in a clean window needs no filter pass
        String ownDisc = LIVE_HEADER + segments("o0", "o1") + "#EXT-X-DISCONTINUITY\n" + segments("o2", "o3");
        r = filter("https://euw24.playlist.ttvnw.net/v1/playlist/ownvariant.m3u8", ownDisc);
        check(r != null && Arrays.equals(r, ownDisc.getBytes(StandardCharsets.UTF_8)), "a clean window with a discontinuity of Twitch's own is served as it came");

        //Twitch starting its numbers over (the stream came back on new ones) starts the filter's over
        String shortHeader = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-TARGETDURATION:6\n";
        r = filterAt(joinUrl, shortHeader + segments("r0", "r1") + "#EXT-X-DISCONTINUITY\n" + adBlock, joinClock + 11000);
        check(mediaSequence(s(r)) == 101 && !s(r).contains("r0.ts") && s(r).contains("r1.ts"), "a window on numbers Twitch started over is served on them");
        String restarted = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:102\n#EXT-X-TARGETDURATION:6\n" + segments("r2", "r3");
        r = filterAt(joinUrl, restarted, joinClock + 13000);
        check(r != null && Arrays.equals(r, restarted.getBytes(StandardCharsets.UTF_8)), "and the windows after it are served as they came again");

        System.out.println("AdPlaylistFilter checks passed: " + checks);
    }
}
