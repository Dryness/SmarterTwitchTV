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

package com.fgl27.twitch;

import android.Manifest;
import android.annotation.SuppressLint;
import android.annotation.TargetApi;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Point;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslCertificate;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.provider.Settings;
import android.transition.ChangeBounds;
import android.transition.Transition;
import android.transition.TransitionManager;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewGroup.LayoutParams;
import android.view.WindowManager;
import android.view.animation.LinearInterpolator;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.Metadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.Timeline;
import androidx.media3.common.Player.PositionInfo;
import androidx.media3.common.TrackGroup;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.Util;
import androidx.media3.exoplayer.DefaultLivePlaybackSpeedControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.analytics.AnalyticsListener;
import androidx.media3.exoplayer.hls.HlsManifest;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.source.TrackGroupArray;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.exoplayer.trackselection.MappingTrackSelector;
import androidx.media3.extractor.metadata.id3.TextInformationFrame;
import androidx.media3.ui.PlayerView;
import com.fgl27.twitch.channels.ChannelsUtils;
import com.fgl27.twitch.DataSource.AdPlaylistFilter;
import com.fgl27.twitch.notification.NotificationUtils;
import com.google.gson.Gson;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.WeakHashMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.SSLSocketFactory;
import net.grandcentrix.tray.AppPreferences;

@SuppressWarnings("WeakerAccess")
@SuppressLint("UnsafeOptInUsageError")
//Media3 issue TODO review and remove this when the problem is resolved
public class PlayerActivity extends Activity {

    private PhoneChatServer phoneChatServer;

    private synchronized PhoneChatServer getPhoneChatServer() {
        if (phoneChatServer == null) phoneChatServer = new PhoneChatServer(getApplicationContext());
        return phoneChatServer;
    }

    private final String TAG = "STTV_PlayerActivity";
    private final Pattern TIME_NAME = Pattern.compile("time=([^\\s]+)");

    private BroadcastReceiver mScreenOffReceiver = null;

    private final int[] keys = { //same order as Main_initClickDoc /smartTwitchTV/app/specific/Main.js
        KeyEvent.KEYCODE_DPAD_UP, //0
        KeyEvent.KEYCODE_DPAD_DOWN, //1
        KeyEvent.KEYCODE_DPAD_LEFT, //2
        KeyEvent.KEYCODE_DPAD_RIGHT, //3
        KeyEvent.KEYCODE_ENTER, //4
        KeyEvent.KEYCODE_F2, //KEYCODE_F2 is mapped as back key //5
        KeyEvent.KEYCODE_PAGE_UP, //6
        KeyEvent.KEYCODE_PAGE_DOWN, //7
        KeyEvent.KEYCODE_3 //8
    };

    private final int[] keysAction = {
        KeyEvent.ACTION_DOWN, //0
        KeyEvent.ACTION_UP //1
    };

    private final int[] idSurface = {
        R.id.player_view, //0
        R.id.player_view2, //1
        R.id.player_view3, //2
        R.id.player_view4, //3
        R.id.player_view_e //4
    };

    private final int[] idTexture = {
        R.id.player_view_texture_view, //0
        R.id.player_view2_texture_view, //1
        R.id.player_view3_texture_view, //2
        R.id.player_view4_texture_view, //3
        R.id.player_view_e_texture_view //4
    };

    private String AppUrl;
    private String userAgent;
    private WebView mWebView;
    private WebView mWebViewKey;
    private boolean isAppUrlPageUrl = true;
    //The app page failed to load and did not load since (read by the ping thread too)
    private volatile boolean pageLoadFailed = false;
    private boolean pageRetryPending = false;
    private boolean keyPageRetryPending = false;
    private int pageRetryCount = 0;

    private boolean PicturePicture;
    private boolean deviceIsTV;
    private boolean MultiStreamEnable;
    private boolean isFullScreen = true;
    private boolean CheckSource = true;
    private int PicturePicturePosition = 0;
    private int PicturePictureSize = 1; //sizes are 0 , 1 , 2, 3, 4
    private int PreviewSize = 1; //sizes are 0 , 1 , 2, 3
    private int FullScreenSize = 3; //sizes are 0 , 1 , 2, 3, 4 ... 2 default 75%
    private int FullScreenPosition = 1; //0 right 1 left
    private float AudioMaxPreviewVisible = 0.3f; //window 0
    private float PingValue = 0f;
    private float PingValueAVG = 0f;
    private long PingCounter = 0L;
    private long PingErrorCounter = 0L;
    private boolean warningShowing = false;
    private boolean WebViewLoaded = false;
    private boolean mWebViewKeyIsShowing = false;
    private long PlayerCurrentPosition = 0L;
    private long SmallPlayerCurrentPosition = 0L;
    private int CurrentPositionTimeout = 500;
    //Wall clock (epoch ms) of main player position 0, from the ID3 tag of the last segment played
    //(segment wall clock minus its position); 0 when unknown. The VOD timeline skips the time the
    //stream was down while VOD chat offsets count wall clock, the web side maps chat with it
    private volatile long PlayerWallClockOffset = 0L;

    private long droppedFrames = 0;
    private float conSpeed = 0f;
    private float netActivity = 0f;
    private long DroppedFramesTotal = 0L;
    private int DeviceRam = 0;
    private String VideoQualityResult = null;
    private String getVideoStatusResult = null;
    private String PreviewPlayerPlaylist;
    private float conSpeedAVG = 0f;
    private float NetActivityAVG = 0f;
    private long NetCounter = 0L;
    private long SpeedCounter = 0L;
    private int mLowLatency = 0;
    private int mLowLatencyVod = 7;
    //The ad shield (see AdShieldStart), set by the web side through SetAdShield
    private volatile boolean mAdShield = false;
    private boolean speedAdjustment = false;
    private boolean AlreadyStarted;
    private boolean onCreateReady;
    private boolean IsStopped;
    private boolean IsInAutoMode = true;
    private boolean PingWarning = true;
    private AppPreferences appPreferences;
    //A layout used to hide a view without using visibility change
    private final FrameLayout.LayoutParams HideLayout = new FrameLayout.LayoutParams(0, 0, 0);
    //The default size for all loading dialog
    private FrameLayout.LayoutParams DefaultLoadingLayout;
    //the default size for the main player 100% width x height
    private FrameLayout.LayoutParams PlayerViewDefaultSize;
    //the default size for the main player when on side by side plus chat 75% width x height
    private FrameLayout.LayoutParams[][] PlayerViewSideBySideSize;
    //the default size for the other player when on PP mode, some positions are also used when on side by side for both players
    private FrameLayout.LayoutParams[][] PlayerViewSmallSize;
    //the default size for the extra player used by side panel and live player feed
    private FrameLayout.LayoutParams[][] PlayerViewExtraLayout;
    //the default size for the players of multiStream 4 player two modes
    private FrameLayout.LayoutParams[] MultiStreamPlayerViewLayout;
    //the default size for the side panel players
    private FrameLayout.LayoutParams PlayerViewSidePanel;
    private FrameLayout.LayoutParams PlayerViewScreensLayout;
    //Base frame holders
    private FrameLayout PreviewHolder;
    private FrameLayout VideoHolder;
    private FrameLayout VideoWebHolder;

    private Point ScreenSize;

    private String IntentObj;
    private String LastIntent;
    private boolean canRunChannel;
    private boolean closeThisCalled;

    private final Handler[] RuntimeHandler = new Handler[2];
    private Handler MainThreadHandler;
    private final Handler[] CurrentPositionHandler = new Handler[2];
    private Handler SaveBackupJsonHandler;
    private Handler NotificationHandler;
    private Handler ToastHandler;
    private Handler ChannelHandler;
    private Handler DeleteHandler;
    private HandlerThread BackGroundThread;

    private Process PingProcess;
    private Runtime PingRuntime;
    private boolean PingSDKBool;

    private final RequestDispatcher requests = new RequestDispatcher();

    private Transition PreviewTransition;

    private final int PlayerAccount = 4;
    private final int PlayerAccountPlus = PlayerAccount + 1;

    private final ProgressBar[] loadingView = new ProgressBar[PlayerAccount + 3];
    private ProgressBar previewLoadingView;

    private boolean IsUsingSurfaceView;
    private boolean reUsePlayer = true;

    //TODO some day convert js to use 0 = live, 1 = vod, 2 = clip, as today is  1 2 3
    private final int[] BUFFER_SIZE = { 100, 100, 100 }; //live, vod, clips

    ////Main Player, PP or MultiStream, Player preview
    private final DefaultTrackSelector.Parameters[] trackSelectorParameters = new DefaultTrackSelector.Parameters[3];
    private final int[] PlayerBitrate = { Integer.MAX_VALUE, Integer.MAX_VALUE, 4000000 };
    private final int[] PlayerResolution = { Integer.MAX_VALUE, Integer.MAX_VALUE, 730 };

    private BlackListMediaCodecSelector BLACKLISTED_CODECS = null;
    private BlackListMediaCodecSelector BLACKLISTED_CODECS_FALLBACK = null;
    //Video decoder each player instance initialized last; players move between positions when one is reused
    private final Map<ExoPlayer, String> VideoDecoderNames = new WeakHashMap<>();
    private String[] BLACKLISTED_QUALITIES = null;

    private final PlayerObj[] PlayerObj = new PlayerObj[PlayerAccountPlus];

    private final boolean[] AudioEnabled = { true, false, false, false, true };

    public class PlayerObj {

        boolean IsPlaying;
        boolean isScreenPreview;
        boolean previewFrameRendered;

        DefaultTrackSelector trackSelector;
        int trackSelectorParametersPosition;

        int loadControlRamDivider;
        int Type;
        int CheckCounter;

        float volume;

        Handler CheckHandler;

        //Paused on its last frame while an ad break holds the live edge, see AdHoldStart.
        //Tied to the media source it was set for, a new stream never starts held
        boolean adHold;
        MediaSource adHoldSource;
        //Where the next start picks up once an ad hold ended, see AdHoldEnd (one shot)
        long adResumeOffsetMs = C.TIME_UNSET;
        //Slowed down by the ad shield to rebuild its buffer, see AdShieldTick
        boolean adShieldSlowed;
        //What the ad shield last saw buffered ahead of this player, a new start begins below any
        //real value so its first tick tells the buffer as still loading
        boolean adShieldStartPending;
        long adShieldBufferedMs = -2000;
        //The playback speed the web side asked for, the ad shield leaves anything but normal alone
        float playbackSpeed = 1f;

        long ResumePosition;
        long LatencyOffSet;

        MediaSource mediaSources;

        PlayerEventListener Listener;
        PlayerView playerView;

        ExoPlayer player;

        PlayerObj(
            boolean IsPlaying,
            boolean isScreenPreview,
            DefaultTrackSelector trackSelector,
            int trackSelectorParameters,
            int loadControlRamDivider,
            int Type,
            int CheckCounter,
            float volume,
            Handler CheckHandler,
            long ResumePosition,
            MediaSource mediaSources,
            PlayerEventListener Listener,
            PlayerView playerView,
            ExoPlayer player,
            long LatencyOffSet
        ) {
            this.IsPlaying = IsPlaying;
            this.isScreenPreview = isScreenPreview;
            this.trackSelector = trackSelector;
            this.trackSelectorParametersPosition = trackSelectorParameters;

            this.loadControlRamDivider = loadControlRamDivider;

            this.Type = Type;
            this.CheckCounter = CheckCounter;

            this.volume = volume;

            this.CheckHandler = CheckHandler;
            this.ResumePosition = ResumePosition;
            this.LatencyOffSet = LatencyOffSet;

            this.mediaSources = mediaSources;
            this.Listener = Listener;

            this.playerView = playerView;
            this.player = player;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);

        //if stopped onResume will be called next let it handle the intent
        //if WebViewLoaded didn't loaded can't call WebView action
        //If didn't started save and let onCreate handle the intent
        if (IsStopped || !WebViewLoaded || !AlreadyStarted) {
            return;
        }

        //This is only handled when the app is open and visible
        boolean isDeeplinkIntent = Objects.equals(intent.getScheme(), Constants.DEEPLINK_SCHEME);
        if (isDeeplinkIntent) {
            HandleDeeplinkIntent(intent);
            //clear deeplink intent Data to avoid calling the same again
            intent.setData(null);
            setIntent(intent);
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        if (!onCreateReady) setTheme(R.style.AppTheme);
        super.onCreate(savedInstanceState);

        //On create is called onResume so prevent it if already set
        if (!onCreateReady) {
            appPreferences = new AppPreferences(this);

            //Start the debug log server early (when enabled) so app/web load issues are captured
            //too, the web settings call later only adjusts it if the setting changed
            DebugLogServer.setEnabled(this, appPreferences.getBoolean(Constants.PREF_DEBUG_LOGS, true));

            //When the ad filter can no longer hide a midroll ask the web to reload the stream,
            //the reload re-requests the token which often comes back ad free
            AdPlaylistFilter.setAdReloadListener(() -> runOnUiThread(this::AdReloadRequest));
            //A held live edge started or ended, pause or resume the players it concerns
            AdPlaylistFilter.setAdHoldListener(() -> runOnUiThread(this::AdHoldCheck));

            Intent intent = getIntent();
            boolean isChannelIntent = Objects.equals(intent.getAction(), Constants.CHANNEL_INTENT);
            boolean isDeeplinkIntent = Objects.equals(intent.getScheme(), Constants.DEEPLINK_SCHEME);
            intent.setAction(null);
            setIntent(intent);

            try {
                setContentView(R.layout.activity_player);
            } catch (Exception e) {
                if (e.getMessage() != null && e.getMessage().toLowerCase().contains("webview")) {
                    Tools.recordException(TAG, "webview onCreate e ", e);
                    // If the system failed to inflate this view because of the WebView (which could
                    // be one of several types of exceptions), it likely means that the system WebView
                    // is either not present (unlikely) OR in the process of being updated (also unlikely).
                    // It's unlikely but we have been receiving a lot of crashes.
                    // In this case, show the user a message and finish the activity
                    Toast.makeText(this, getString(R.string.webview_exception), Toast.LENGTH_LONG).show();
                    finishAndRemoveTask();
                    return;
                } else throw e;
            }

            SetDefaultLoadingLayout();

            appPreferences.put(Constants.PREF_APP_RUNNING, true);
            IsStopped = false;
            AlreadyStarted = true;
            onCreateReady = true;

            //Main loop threads
            Looper MainLooper = Looper.getMainLooper();
            MainThreadHandler = new Handler(MainLooper);
            CurrentPositionHandler[0] = new Handler(MainLooper);
            CurrentPositionHandler[1] = new Handler(MainLooper);
            for (int i = 0; i < PlayerAccountPlus; i++) {
                PlayerObj[i] = new PlayerObj(false, false, null, 0, 2, 0, 0, 1.0f, null, 0, null, null, null, null, 0);
                PlayerObj[i].CheckHandler = new Handler(MainLooper);
            }

            //BackGroundThread Etc threads that may or may not use delay to start
            BackGroundThread = new HandlerThread("BGT");
            BackGroundThread.start();
            Looper BackGroundThreadLooper = BackGroundThread.getLooper();

            NotificationHandler = new Handler(BackGroundThreadLooper);
            ToastHandler = new Handler(BackGroundThreadLooper);
            SaveBackupJsonHandler = new Handler(BackGroundThreadLooper);
            ChannelHandler = new Handler(BackGroundThreadLooper);
            DeleteHandler = new Handler(BackGroundThreadLooper);

            SetPing();

            deviceIsTV = Tools.deviceIsTV(this);
            canRunChannel = deviceIsTV && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O;

            if (canRunChannel && isChannelIntent) {
                SaveChannelIntent(intent);
            } else if (isDeeplinkIntent) {
                SaveDeeplinkIntent(intent);
            }

            userAgent = Util.getUserAgent(this, TAG);

            PreviewHolder = findViewById(R.id.previewholder);
            VideoHolder = findViewById(R.id.videoholder);
            VideoWebHolder = findViewById(R.id.videowebholder);

            setPlayerSurface(true);

            DeviceRam = Tools.DeviceRam(this);

            initializeWebview();

            StopNotificationService();

            try {
                requests.execute(() -> Tools.GetUpdateFile(getApplicationContext()));
            } catch (java.util.concurrent.RejectedExecutionException e) {
                // The update file is also created lazily by DownloadAPK; a later attempt can retry.
                Tools.recordException(TAG, "Update file preparation rejected ", e);
            }

            registerScreenReceiver();
        }
    }

    private void SetDefaultLoadingLayout() {
        //TODO check deprecation
        ScreenSize = Tools.ScreenSize(getWindowManager().getDefaultDisplay());
        float Density = this.getResources().getDisplayMetrics().density;

        float Scale = (float) ScreenSize.y / 1080.0f;
        float ScaleDensity = Density / 2.0f;

        int DefaultSize = Math.round((40 * Density * Scale) / ScaleDensity);
        DefaultLoadingLayout = new FrameLayout.LayoutParams(DefaultSize, DefaultSize, Gravity.CENTER);

        loadingView[6] = findViewById(R.id.loading2);
        FrameLayout.LayoutParams DefaultLoadingLayoutBottom = new FrameLayout.LayoutParams(DefaultSize, DefaultSize, Gravity.CENTER | Gravity.BOTTOM);
        DefaultLoadingLayoutBottom.bottomMargin = (int) (((ScreenSize.x / 40) * Density) / ScaleDensity);
        loadingView[6].setLayoutParams(DefaultLoadingLayoutBottom);

        loadingView[5] = findViewById(R.id.loading);
        loadingView[5].setLayoutParams(DefaultLoadingLayout);

        previewLoadingView = findViewById(R.id.loading_preview);

        //Set default warning text size base on screen size
        float textSize = (ScreenSize.y / 100.0f) * ScaleDensity * 2;
        TextView warning = findViewById(R.id.warning);
        warning.setTextSize(TypedValue.COMPLEX_UNIT_DIP, textSize);
    }

    public void setPlayerSurface(boolean surface_view) {
        IsUsingSurfaceView = surface_view;

        int[] idGone = idTexture, idVisible = idSurface;
        //Some old devices (old OS N or older) is need to use texture_view to have a proper working PP mode
        if (!surface_view) {
            idGone = idSurface;
            idVisible = idTexture;
        }

        for (int i = 0; i < PlayerAccountPlus; i++) {
            PlayerObj[i].playerView = findViewById(idGone[i]);
            PlayerObj[i].playerView.setVisibility(View.GONE);
            PlayerObj[i].playerView = findViewById(idVisible[i]);
        }

        PlayerObj[0].playerView.setVisibility(View.VISIBLE);
        for (int i = 1; i < PlayerAccountPlus; i++) {
            PlayerObj[i].playerView.setVisibility(View.GONE);
        }

        for (int i = 0; i < PlayerAccountPlus; i++) {
            loadingView[i] = PlayerObj[i].playerView.findViewById(androidx.media3.ui.R.id.exo_buffering);
            loadingView[i].setIndeterminateTintList(ColorStateList.valueOf(Color.WHITE));
            loadingView[i].setBackgroundResource(R.drawable.shadow);
            loadingView[i].setLayoutParams(DefaultLoadingLayout);
        }
    }

    private boolean AllMainPlayerInUse() {
        for (int i = 0; i < PlayerAccount; i++) {
            if (PlayerObj[i].player == null) {
                return false;
            }
        }

        return true;
    }

    private boolean AllMainPlayerNotInUse() {
        for (int i = 0; i < PlayerAccount; i++) {
            if (PlayerObj[i].player != null) {
                return false;
            }
        }

        return true;
    }

    private boolean CanReUsePlayer(String mainPlaylistString, int trackSelectorParametersPosition) {
        //If all 4 player are running skip checking resolution and bitrate as we are update multiStream base on multiStream dialog
        //With is a special case always different
        return (
            reUsePlayer &&
            PlayerObj[4].player != null &&
            PreviewPlayerPlaylist != null &&
            Objects.equals(mainPlaylistString, PreviewPlayerPlaylist) &&
            !(trackSelectorParametersPosition == 0 && PreviewOnFallbackDecoder()) &&
            (AllMainPlayerInUse() ||
                (PlayerBitrate[PlayerObj[4].trackSelectorParametersPosition] == PlayerBitrate[trackSelectorParametersPosition] &&
                    PlayerResolution[PlayerObj[4].trackSelectorParametersPosition] == PlayerResolution[trackSelectorParametersPosition]))
        );
    }

    //A preview that fell back to a blacklisted decoder (the hardware one was in use, see SetupPlayer) would keep it
    //as the main player, so the main player loads the stream itself instead
    private boolean PreviewOnFallbackDecoder() {
        String decoder = VideoDecoderNames.get(PlayerObj[4].player);

        return decoder != null && BLACKLISTED_CODECS != null && BLACKLISTED_CODECS.isBlackListedVideoDecoder(decoder);
    }

    private void ReUsePlayer(int PlayerObjPosition) {
        if (PlayerObj[PlayerObjPosition].player != null) {
            PlayerObj[PlayerObjPosition].player.removeListener(PlayerObj[PlayerObjPosition].Listener);
        }

        //PP Multi player may not be in use, check and make visible
        if (PlayerObj[PlayerObjPosition].playerView.getVisibility() != View.VISIBLE) {
            PlayerObj[PlayerObjPosition].playerView.setVisibility(View.VISIBLE);
        }

        PlayerObj[4].Listener.UpdatePosition(PlayerObjPosition);
        PlayerObj[PlayerObjPosition].Listener = PlayerObj[4].Listener;

        PlayerObj[PlayerObjPosition].trackSelector = PlayerObj[4].trackSelector;
        PlayerObj[PlayerObjPosition].mediaSources = PlayerObj[4].mediaSources;
        boolean previewHeld = PlayerObj[4].adHold;
        PlayerObj[PlayerObjPosition].adHoldSource = PlayerObj[4].adHoldSource;
        AdHoldSet(4, false);
        AdHoldSet(PlayerObjPosition, previewHeld);

        //The player that comes in runs at normal speed, the ad shield state of the slot was the old player's
        PlayerObj[PlayerObjPosition].adShieldSlowed = PlayerObj[4].adShieldSlowed;
        PlayerObj[PlayerObjPosition].adShieldBufferedMs = PlayerObj[4].adShieldBufferedMs;
        PlayerObj[PlayerObjPosition].playbackSpeed = PlayerObj[4].playbackSpeed;
        PlayerObj[PlayerObjPosition].adResumeOffsetMs = C.TIME_UNSET;
        PlayerObj[PlayerObjPosition].adShieldStartPending = AdShieldApplies(PlayerObjPosition) && !previewHeld;
        AdShieldScheduleTick();

        ExoPlayer tempPlayer = PlayerObj[PlayerObjPosition].player;
        PlayerObj[PlayerObjPosition].player = PlayerObj[4].player;
        PlayerObj[4].player = tempPlayer;
        AdShieldStart(PlayerObjPosition);

        PlayerObj[PlayerObjPosition].playerView.setPlayer(PlayerObj[PlayerObjPosition].player);
        PlayerObj[PlayerObjPosition].player.setPlayWhenReady(!PlayerObj[PlayerObjPosition].adHold);

        if (BLACKLISTED_QUALITIES != null && (IsInAutoMode || MultiStreamEnable || PicturePicture)) {
            setEnabledQualities(PlayerObjPosition);
        } else {
            PlayerObj[PlayerObjPosition].trackSelector.setParameters(
                    trackSelectorParameters[PlayerObj[PlayerObjPosition].trackSelectorParametersPosition]
                );
        }

        if (PlayerObjPosition == 0) {
            GetCurrentPosition();
        }

        resetPreviewFade(PlayerObj[4].playerView);
        resetPreviewFade(PlayerObj[PlayerObjPosition].playerView);
        PlayerObj[4].playerView.setPlayer(null);
        Clear_PreviewPlayer();

        ApplyAudioAll();
    }

    private void preparePreviewFade(int position) {
        PlayerObj[position].previewFrameRendered = false;
        PlayerView view = PlayerObj[position].playerView;
        if (view == null) return;
        resetPreviewFade(view);
        if (!IsUsingSurfaceView && (position == 4 || PlayerObj[position].isScreenPreview)) {
            view.setAlpha(0f);
        }
    }

    private void fadePreviewReveal(PlayerView view) {
        if (view == null || IsUsingSurfaceView) return;
        view.animate().cancel();
        view.setAlpha(0f);
        view.animate().alpha(1f).setDuration(180).setInterpolator(new LinearInterpolator()).start();
    }

    private void resetPreviewFade(PlayerView view) {
        if (view == null) return;
        view.animate().cancel();
        view.setAlpha(1f);
        View shutter = view.findViewById(androidx.media3.ui.R.id.exo_shutter);
        if (shutter != null) {
            shutter.animate().cancel();
            shutter.setAlpha(1f);
            if (view.getPlayer() == null) shutter.setVisibility(View.VISIBLE);
        }
    }

    private void SetupPlayer(int PlayerObjPosition) {
        if (IsStopped) {
            monStop();
            return;
        }

        if (BuildConfig.DEBUG) {
            Log.i(
                TAG,
                "SetupPlayer position " +
                PlayerObjPosition +
                " PlayerObj[PlayerObjPosition].player == null " +
                (PlayerObj[PlayerObjPosition].player == null)
            );
        }

        PlayerObj[PlayerObjPosition].CheckHandler.removeCallbacksAndMessages(null);
        PlayerObj[PlayerObjPosition].LatencyOffSet = 0;

        //Change the visibility before starting the player, as some device will have error on visibility changes
        if (PlayerObj[PlayerObjPosition].playerView.getVisibility() != View.VISIBLE) PlayerObj[PlayerObjPosition].playerView.setVisibility(
                View.VISIBLE
            );

        if (PlayerObj[PlayerObjPosition].player == null) {
            PlayerObj[PlayerObjPosition].trackSelector = new DefaultTrackSelector(this);
            PlayerObj[PlayerObjPosition].trackSelector.setParameters(
                    trackSelectorParameters[PlayerObj[PlayerObjPosition].trackSelectorParametersPosition]
                );

            DefaultRenderersFactory renderersFactory = new DefaultRenderersFactory(this);

            //The preview player runs alongside the main player, on devices that allow a single hardware decoder instance
            //the hardware decoder init fails (error 4001), fall back to the next decoder, the blacklisted software ones last
            if (PlayerObjPosition == 4) {
                renderersFactory.setEnableDecoderFallback(true);
                if (BLACKLISTED_CODECS_FALLBACK != null) renderersFactory.setMediaCodecSelector(BLACKLISTED_CODECS_FALLBACK);
            } else if (BLACKLISTED_CODECS != null) renderersFactory.setMediaCodecSelector(BLACKLISTED_CODECS);

            PlayerObj[PlayerObjPosition].player = new ExoPlayer.Builder(this, renderersFactory)
                .setTrackSelector(PlayerObj[PlayerObjPosition].trackSelector)
                .setLoadControl(
                    Tools.getLoadControl(
                        BUFFER_SIZE[PlayerObj[PlayerObjPosition].Type - 1],
                        DeviceRam / PlayerObj[PlayerObjPosition].loadControlRamDivider
                    )
                )
                .setLivePlaybackSpeedControl(
                    new DefaultLivePlaybackSpeedControl.Builder().setFallbackMaxPlaybackSpeed(1.0f).setFallbackMinPlaybackSpeed(1.0f).build()
                )
                .build();

            PlayerObj[PlayerObjPosition].playerView.setPlayer(PlayerObj[PlayerObjPosition].player);

            PlayerObj[PlayerObjPosition].Listener = new PlayerEventListener(PlayerObjPosition);
            PlayerObj[PlayerObjPosition].player.addListener(PlayerObj[PlayerObjPosition].Listener);

            PlayerObj[PlayerObjPosition].player.addAnalyticsListener(new AnalyticsEventListener(PlayerObj[PlayerObjPosition].player));
        }

        preparePreviewFade(PlayerObjPosition);

        //A reset during an ad hold (excused player errors) stays paused on the first frame, the
        //hold check resumes it once the break is over. Any other stream starts normally
        if (PlayerObj[PlayerObjPosition].adHold && PlayerObj[PlayerObjPosition].adHoldSource != PlayerObj[PlayerObjPosition].mediaSources) {
            AdHoldSet(PlayerObjPosition, false);
        }
        if (PlayerObj[PlayerObjPosition].adHold) {
            AdHoldScheduleCheck();
            AdHoldTickStart();
        }

        //A new start plays at its own speed, the ad shield only slows a player down when needed
        AdShieldSlow(PlayerObjPosition, false);
        PlayerObj[PlayerObjPosition].adShieldBufferedMs = -2000;

        PlayerObj[PlayerObjPosition].player.setPlayWhenReady(!PlayerObj[PlayerObjPosition].adHold);
        if (PlayerObjPosition == 0) PlayerWallClockOffset = 0L;
        PlayerObj[PlayerObjPosition].player.setMediaSource(PlayerObj[PlayerObjPosition].mediaSources, AdStartPositionMs(PlayerObjPosition));

        PlayerObj[PlayerObjPosition].player.prepare();

        if (PlayerObjPosition < 4) AdShieldScheduleTick();

        KeepScreenOn(true);

        if (PlayerObjPosition < 4) {
            //Main players
            ApplyAudioAll();

            //Player can only be accessed from main thread so start a "position listener" to pass the value to WebView
            if (PlayerObjPosition == 0) {
                PlayerCurrentPosition = PlayerObj[PlayerObjPosition].ResumePosition == C.TIME_UNSET ? 0 : PlayerObj[PlayerObjPosition].ResumePosition;

                GetCurrentPosition();
            }

            hideLoading(5);
            droppedFrames = 0;
            NetActivityAVG = 0;
            NetCounter = 0;
        } else {
            //Preview player
            SetAudio(PlayerObjPosition, PlayerObj[PlayerObjPosition].volume);

            if (PlayerObj[PlayerObjPosition].Type > 1) {
                SmallPlayerCurrentPosition = PlayerObj[PlayerObjPosition].ResumePosition == C.TIME_UNSET
                    ? 0
                    : PlayerObj[PlayerObjPosition].ResumePosition;

                GetCurrentPositionSmall();
            }
        }
    }

    private void Set_PlayerObj(boolean isScreenPreview, int Type, long ResumePosition, int trackSelectorParametersPosition, int position) {
        PlayerObj[position].isScreenPreview = isScreenPreview;
        PlayerObj[position].trackSelectorParametersPosition = trackSelectorParametersPosition;
        PlayerObj[position].Type = Type;
        PlayerObj[position].loadControlRamDivider = PlayerObj[position].Type > 1 ? 1 : 2;
        PlayerObj[position].CheckCounter = 0;
        PlayerObj[position].ResumePosition = ResumePosition > 0 && PlayerObj[position].Type > 1 ? ResumePosition : C.TIME_UNSET;
    }

    private int getLowLatency(int Type) {
        return Type == 1 ? mLowLatency : mLowLatencyVod;
    }

    //The low latency mode of a live player starting on a main position: none for a shielded one,
    //it starts where the ad shield wants it (see AdShieldStart) and the player's own live
    //offset logic must not pull it back towards the edge
    private int getLowLatency(int Type, int position) {
        return AdShieldApplies(Type, position) ? 0 : getLowLatency(Type);
    }

    //Whether the ad shield is on for a live player on this position: a main player (the previews
    //excluded) with the ad filter on
    private boolean AdShieldApplies(int Type, int position) {
        return mAdShield && AdPlaylistFilter.enabled && Type == 1 && position < 4;
    }

    private boolean AdShieldApplies(int position) {
        return PlayerObj[position] != null && AdShieldApplies(PlayerObj[position].Type, position);
    }

    private void ResetPPView() {
        VideoHolder.bringChildToFront(PlayerObj[1].playerView);

        //Reset the Z position of the PP player so it show above the other
        if (IsUsingSurfaceView) {
            PlayerView ViewOnTop = PlayerObj[1].playerView;
            PlayerView ViewOnBottom = PlayerObj[0].playerView;

            SurfaceView TopSurfaceView = (SurfaceView) ViewOnTop.getVideoSurfaceView();
            SurfaceView BottomSurfaceView = (SurfaceView) ViewOnBottom.getVideoSurfaceView();

            if (TopSurfaceView != null && BottomSurfaceView != null) {
                //Try to prevent... The specified child already has a parent. You must call removeView() on the child's parent first.
                try {
                    //Remove both player view so they order gets reset, with just setZOrderMediaOverlay the effect will not work on Android 7  and older OS
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                        VideoHolder.removeView(ViewOnBottom);
                        VideoHolder.removeView(ViewOnTop);
                    }

                    TopSurfaceView.setZOrderMediaOverlay(true);
                    BottomSurfaceView.setZOrderMediaOverlay(false);

                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                        VideoHolder.addView(ViewOnBottom);
                        VideoHolder.addView(ViewOnTop);
                    }
                } catch (Exception ignore) {}
            }
        }
    }

    private void Clear_PreviewPlayer() {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "Clear_PreviewPlayer");
        }

        releasePlayer(4);
        ApplyAudioAll();

        //Try to prevent... The specified child already has a parent. You must call removeView() on the child's parent first.
        try {
            //This also prevent the SurfaceView not be visible on the same situation
            if (IsUsingSurfaceView) {
                PreviewHolder.removeView(PlayerObj[4].playerView);
                PreviewHolder.addView(PlayerObj[4].playerView);
            }
        } catch (Exception ignore) {}

        CurrentPositionHandler[1].removeCallbacksAndMessages(null);
        SmallPlayerCurrentPosition = 0L;

        PlayerObj[4].ResumePosition = 0L;
        CheckKeepScreenOn();
    }

    private void ClearPlayer(int position) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "ClearPlayer position " + position);
        }

        releasePlayer(position);

        CheckKeepScreenOn();
    }

    private void CheckKeepScreenOn() {
        //All players are close enable screen saver
        if (AllMainPlayerNotInUse()) {
            KeepScreenOn(false);
            CurrentPositionHandler[0].removeCallbacksAndMessages(null);
            CurrentPositionHandler[1].removeCallbacksAndMessages(null);
        }
    }

    //Stop the player called from js, clear it all
    private void ResetPlayerState() {
        PicturePicture = false;

        for (int i = 0; i < PlayerAccount; i++) {
            releasePlayer(i);
            clearResumePosition(i);
        }

        KeepScreenOn(false);
    }

    //Main release function
    private void releasePlayer(int position) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "releasePlayer start position " + position);
        }

        PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);
        if (position == 0) hidePreviewLoading();
        resetPreviewFade(PlayerObj[position].playerView);
        PlayerObj[position].playerView.setVisibility(View.GONE);
        //A stopped player is no longer held, drops its ads in progress label
        AdHoldSet(position, false);

        if (PlayerObj[position].player != null) {
            //Remove the listener before release as release may crash the player and restart the playback on background
            PlayerObj[position].player.removeListener(PlayerObj[position].Listener);

            if (BuildConfig.DEBUG) {
                Log.i(TAG, "releasePlayer notnull release position " + position);
            }
            PlayerObj[position].player.setPlayWhenReady(false);
            releasePlayerWithTry(position, true);
        }

        PlayerObj[position].player = null;
        PlayerObj[position].trackSelector = null;
        PlayerObj[position].Listener = null;

        PlayerObj[position].CheckCounter = 0;
        PlayerObj[position].IsPlaying = false;
        PlayerObj[position].previewFrameRendered = false;

        PlayerObj[position].LatencyOffSet = 0;
    }

    //Simple release function
    private void SimpleReleasePlayer(int position) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "SimpleReleasePlayer position " + position);
        }

        PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);

        if (PlayerObj[position].player != null) {
            //Remove the listener before release as release may crash the player and restart the playback on background
            PlayerObj[position].player.removeListener(PlayerObj[position].Listener);

            releasePlayerWithTry(position, true);
            PlayerObj[position].player = null;
        }
    }

    //Some devices may crash trying to release the player try again... may not solve need more testing
    private void releasePlayerWithTry(int position, boolean tryAgain) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "releasePlayerWithTry position " + position);
        }

        try {
            PlayerObj[position].player.release();
        } catch (Exception e) {
            Tools.recordException(TAG, "releasePlayerTry Exception ", e);

            if (tryAgain) {
                releasePlayerWithTry(position, false);
            }
        }
    }

    // After a stream loses connection with the serve the stream will not end
    // as there is a twitch feature to keep the stream open for sometime to see if it recuperates
    // so the stream doesn't loses views.
    // But when that happens the stream TS tag EXT-X-PROGRAM-DATE-TIME get out of sink
    // causing the LiveOffset to be wrong using a simple check we can prevent it.
    private long getCurrentLiveOffset(int PlayerObjPosition, long Duration, long Position) {
        long LiveOffset = PlayerObj[PlayerObjPosition].player.getCurrentLiveOffset();
        long Offset = Duration - Position;

        if (PlayerObj[PlayerObjPosition].LatencyOffSet == 0 && Offset > 0 && LiveOffset > (Offset + 3000)) { // 3000 minor extra offset as some streams LiveOffset maybe very close to Offset
            PlayerObj[PlayerObjPosition].LatencyOffSet = LiveOffset - Offset;
            //            Log.d("TAG1", "Duration " + Duration);
            //            Log.d("TAG1", "Position " + Position);
            //            Log.d("TAG1", "LiveOffset " + LiveOffset);
            //            Log.d("TAG1", "LatencyOffSet " + PlayerObj[PlayerObjPosition].LatencyOffSet);
            //            Log.d("TAG1", "LiveOffset " + (LiveOffset - PlayerObj[PlayerObjPosition].LatencyOffSet));

        }

        //PlayerObjPosition, not 0: with picture in picture this runs for the small player too,
        //reading player 0 here corrupts the small player latency and resets the main player offset
        LiveOffset -= PlayerObj[PlayerObjPosition].LatencyOffSet;

        if (LiveOffset < 0) {
            PlayerObj[PlayerObjPosition].LatencyOffSet = 0;
        }

        return LiveOffset;
    }

    //Basic player position setting, for resume playback
    private void clearResumePosition(int position) {
        PlayerObj[position].ResumePosition = C.TIME_UNSET;
    }

    private void updateResumePosition(int position) {
        if (PlayerObj[position].Type == 1) { //Live
            clearResumePosition(position);
        } else if (PlayerObj[position].player != null && PlayerObj[position].CheckCounter < 2) { //VOD/Clip
            // If PlayerCheckCounter > 1 we already have restarted the player so the value of getCurrentPosition
            // is already gone and we already saved the correct PlayerObj[position].ResumePosition

            PlayerObj[position].ResumePosition = GetResumePosition(position);
        }
    }

    private long GetResumePosition(int position) {
        return PlayerObj[position].player != null && PlayerObj[position].player.isCurrentMediaItemSeekable()
            ? Math.max(0, PlayerObj[position].player.getCurrentPosition())
            : C.TIME_UNSET;
    }

    public void KeepScreenOn(boolean keepOn) {
        //On android 6 this seems to cause a exception
        //Didn't manage to catch it on a device I own
        //after this try was added no more reports
        try {
            if (keepOn) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Exception e) {
            Tools.recordException(TAG, "KeepScreenOn Exception ", e);
        }
    }

    private void showLoading() {
        loadingView[5].setVisibility(View.VISIBLE);
    }

    private void showLoadingButtonDialog() {
        loadingView[6].setVisibility(View.VISIBLE);
    }

    private void hideLoading(int position) {
        loadingView[position].setVisibility(View.GONE);
    }

    private void showPreviewLoading(FrameLayout.LayoutParams box) {
        if (previewLoadingView == null || box == null || DefaultLoadingLayout == null) return;
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            DefaultLoadingLayout.width,
            DefaultLoadingLayout.height,
            Gravity.LEFT | Gravity.BOTTOM
        );
        params.leftMargin = box.leftMargin + Math.max(0, (box.width - DefaultLoadingLayout.width) / 2);
        params.bottomMargin = box.bottomMargin + Math.max(0, (box.height - DefaultLoadingLayout.height) / 2);
        previewLoadingView.setLayoutParams(params);
        previewLoadingView.setVisibility(View.VISIBLE);
    }

    private void hidePreviewLoading() {
        if (previewLoadingView != null && previewLoadingView.getVisibility() != View.GONE) {
            previewLoadingView.setVisibility(View.GONE);
        }
    }

    private void SetDefaultLayouts() {
        PreviewTransition = new ChangeBounds();
        PreviewTransition.setDuration(200);
        PreviewTransition.setInterpolator(new LinearInterpolator());

        int[] positions = {
            Gravity.RIGHT | Gravity.BOTTOM, //0
            Gravity.RIGHT | Gravity.CENTER, //1
            Gravity.RIGHT | Gravity.TOP, //2
            Gravity.CENTER | Gravity.TOP, //3
            Gravity.LEFT | Gravity.TOP, //4
            Gravity.LEFT | Gravity.CENTER, //5
            Gravity.LEFT | Gravity.BOTTOM, //6
            Gravity.CENTER | Gravity.BOTTOM //7
        };

        float Density = this.getResources().getDisplayMetrics().density;
        float ScaleDensity = Density / 2.0f;

        int HeightDefault = ScreenSize.y;
        int WidthDefault = ScreenSize.x;

        //Default players sizes
        PlayerViewDefaultSize = new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.TOP);

        //PlayerView player used on preview feed positions and sizes
        int[] ExtraWidth = { (WidthDefault / 5), (int) (WidthDefault / 3.77), (int) (WidthDefault / 3.25), (int) (WidthDefault / 2.7) };
        int[] ExtraHeight = { (HeightDefault / 5), (int) (HeightDefault / 3.77), (int) (HeightDefault / 3.25), (int) (HeightDefault / 2.7) };
        PlayerViewExtraLayout = new FrameLayout.LayoutParams[ExtraWidth.length][5];

        int margin, i, j, len = PlayerViewExtraLayout.length, lenEx;
        for (i = 0; i < len; i++) {
            PlayerViewExtraLayout[i][0] = new FrameLayout.LayoutParams(ExtraWidth[i], ExtraHeight[i], Gravity.LEFT | Gravity.BOTTOM);
            PlayerViewExtraLayout[i][1] = new FrameLayout.LayoutParams(ExtraWidth[i], ExtraHeight[i], Gravity.LEFT | Gravity.BOTTOM);
            PlayerViewExtraLayout[i][2] = new FrameLayout.LayoutParams(ExtraWidth[i], ExtraHeight[i], Gravity.CENTER | Gravity.BOTTOM);
            PlayerViewExtraLayout[i][3] = new FrameLayout.LayoutParams(ExtraWidth[i], ExtraHeight[i], Gravity.RIGHT | Gravity.BOTTOM);
            PlayerViewExtraLayout[i][4] = new FrameLayout.LayoutParams(ExtraWidth[i], ExtraHeight[i], Gravity.RIGHT | Gravity.BOTTOM);

            lenEx = PlayerViewExtraLayout[i].length;
            for (j = 0; j < lenEx; j++) {
                PlayerViewExtraLayout[i][j].bottomMargin = (int) (((ScreenSize.x / 22) * Density) / ScaleDensity);
            }

            margin = WidthDefault / 5; //The screen has 5 thumbnails
            margin = (margin + (margin / 2)) - (ExtraWidth[i] / 2);

            PlayerViewExtraLayout[i][1].leftMargin = margin; //Center on the middle of seconds thumb
            PlayerViewExtraLayout[i][3].rightMargin = margin; //Center on the middle of fourth thumb
        }

        int[] PlayerViewSideBySideHeight = {
            (int) (HeightDefault * 0.90),
            (int) (HeightDefault * 0.85),
            (int) (HeightDefault * 0.80),
            (int) (HeightDefault * 0.75),
            (int) (HeightDefault * 0.70),
            (int) (HeightDefault * 0.65),
            (int) (HeightDefault * 0.60)
        };
        int[] PlayerViewSideBySideWidth = {
            (int) (WidthDefault * 0.90),
            (int) (WidthDefault * 0.85),
            (int) (WidthDefault * 0.80),
            (int) (WidthDefault * 0.75),
            (int) (WidthDefault * 0.70),
            (int) (WidthDefault * 0.65),
            (int) (WidthDefault * 0.60)
        };

        len = PlayerViewSideBySideWidth.length;
        PlayerViewSideBySideSize = new FrameLayout.LayoutParams[2][len];
        for (i = 0; i < len; i++) {
            PlayerViewSideBySideSize[0][i] = new FrameLayout.LayoutParams(
                PlayerViewSideBySideWidth[i],
                PlayerViewSideBySideHeight[i],
                Gravity.RIGHT | Gravity.CENTER
            );

            PlayerViewSideBySideSize[1][i] = new FrameLayout.LayoutParams(
                PlayerViewSideBySideWidth[i],
                PlayerViewSideBySideHeight[i],
                Gravity.LEFT | Gravity.CENTER
            );
        }

        //Small player sizes and positions
        int[] SmallPlayerSizesHeight = {
            (HeightDefault / 2),
            (int) (HeightDefault / 2.5),
            (HeightDefault / 3),
            (int) (HeightDefault / 3.5),
            (HeightDefault / 4)
        };
        int[] SmallPlayerSizesWidth = {
            (WidthDefault / 2),
            (int) (WidthDefault / 2.5),
            (WidthDefault / 3),
            (int) (WidthDefault / 3.5),
            (WidthDefault / 4)
        };
        PlayerViewSmallSize = new FrameLayout.LayoutParams[8][SmallPlayerSizesHeight.length];
        len = PlayerViewSmallSize.length;
        for (i = 0; i < len; i++) {
            for (j = 0; j < PlayerViewSmallSize[i].length; j++) {
                PlayerViewSmallSize[i][j] = new FrameLayout.LayoutParams(SmallPlayerSizesWidth[j], SmallPlayerSizesHeight[j], positions[i]);
            }
        }
        //The side PP player
        PlayerObj[1].playerView.setLayoutParams(PlayerViewSmallSize[PicturePicturePosition][PicturePictureSize]);

        //MultiStream
        MultiStreamPlayerViewLayout = new FrameLayout.LayoutParams[8];
        //4 way same size
        MultiStreamPlayerViewLayout[0] = new FrameLayout.LayoutParams((WidthDefault / 2), (HeightDefault / 2), positions[4]);
        MultiStreamPlayerViewLayout[1] = new FrameLayout.LayoutParams((WidthDefault / 2), (HeightDefault / 2), positions[2]);

        MultiStreamPlayerViewLayout[2] = new FrameLayout.LayoutParams((WidthDefault / 2), (HeightDefault / 2), positions[6]);

        MultiStreamPlayerViewLayout[3] = new FrameLayout.LayoutParams((WidthDefault / 2), (HeightDefault / 2), positions[0]);

        //4 way main big
        MultiStreamPlayerViewLayout[4] = new FrameLayout.LayoutParams(((WidthDefault * 2) / 3), ((HeightDefault * 2) / 3), positions[4]);

        MultiStreamPlayerViewLayout[5] = new FrameLayout.LayoutParams((WidthDefault / 3), (HeightDefault / 3), positions[6]);

        MultiStreamPlayerViewLayout[6] = new FrameLayout.LayoutParams((WidthDefault / 3), (HeightDefault / 3), positions[7]);

        MultiStreamPlayerViewLayout[7] = new FrameLayout.LayoutParams((WidthDefault / 3), (HeightDefault / 3), positions[0]);
    }

    //Used in side-by-side mode chat plus video
    private void updateVideSize(boolean FullScreen) {
        isFullScreen = FullScreen;
        if (FullScreen) PlayerObj[0].playerView.setLayoutParams(PlayerViewDefaultSize); //100% width x height
        else PlayerObj[0].playerView.setLayoutParams(PlayerViewSideBySideSize[FullScreenPosition][FullScreenSize]); //CENTER_VERTICAL 75% width x height

        //reset track selector as SwitchPlayer may have skipped if isFullScreen == false
        if (IsInAutoMode) {
            PlayerObjUpdateTrackSelector(0, 0);
        }
    }

    private void updateVideSizePP(boolean FullScreen) {
        isFullScreen = FullScreen;
        if (FullScreen) {
            PlayerObj[0].playerView.setLayoutParams(PlayerViewDefaultSize);
            UpdateSizePosSmall(1, false);

            //reset track selector as SwitchPlayer may have skipped if isFullScreen == false
            for (int i = 0; i < 2; i++) {
                PlayerObjUpdateTrackSelector(i, i);
            }
        } else {
            PlayerObj[0].playerView.setLayoutParams(PlayerViewSmallSize[3][0]); //center top 50% width x height
            PlayerObj[1].playerView.setLayoutParams(PlayerViewSmallSize[7][0]); //center bottom 50% width x height
        }
    }

    private void SwitchPlayer() {
        PlayerObj tempPlayerObj = PlayerObj[0];
        PlayerObj[0] = PlayerObj[1];
        PlayerObj[1] = tempPlayerObj;

        //UpdatePosition before the rest as ResetPPView and PlayerObjUpdateTrackSelector can cause player errors
        for (int i = 0; i < 2; i++) {
            if (PlayerObj[i].Listener != null) PlayerObj[i].Listener.UpdatePosition(i);
        }

        if (isFullScreen) {
            PlayerObj[0].playerView.setLayoutParams(PlayerViewDefaultSize);
            PlayerObj[1].playerView.setLayoutParams(PlayerViewSmallSize[PicturePicturePosition][PicturePictureSize]);
            ResetPPView();

            for (int i = 0; i < 2; i++) {
                PlayerObjUpdateTrackSelector(i, i);
            }
        } else {
            updateVideSizePP(false);
            ResetPPView();
        }

        ApplyAudioAll();
    }

    public void PlayerObjUpdateTrackSelectorParameters(int ParametersPos, Context context, int width) {
        //https://developer.android.com/reference/kotlin/androidx/media3/exoplayer/trackselection/DefaultTrackSelector.ParametersBuilder
        trackSelectorParameters[ParametersPos] = DefaultTrackSelector.Parameters.getDefaults(context)
            .buildUpon()
            .setMaxVideoBitrate(PlayerBitrate[ParametersPos])
            .setMaxVideoSize(width, PlayerResolution[ParametersPos])
            .setAllowVideoNonSeamlessAdaptiveness(true)
            .setAllowVideoMixedMimeTypeAdaptiveness(true)
            .setAllowVideoMixedDecoderSupportAdaptiveness(true)
            .setViewportSize(
                //set this to play resolution bigger then current screen resolution
                Integer.MAX_VALUE,
                Integer.MAX_VALUE,
                false
            )
            .setExceedRendererCapabilitiesIfNecessary(true)
            .build();
    }

    public void PlayerObjUpdateTrackSelector(int PlayerObjPos, int ParametersPos) {
        PlayerObj[PlayerObjPos].trackSelectorParametersPosition = ParametersPos;

        if (PlayerObj[PlayerObjPos].trackSelector != null) {
            if (BLACKLISTED_QUALITIES == null) PlayerObj[PlayerObjPos].trackSelector.setParameters(trackSelectorParameters[ParametersPos]);
            else setEnabledQualities(ParametersPos);
        }
    }

    public void SetAudio(int pos, float volume) {
        if (PlayerObj[pos].player != null) PlayerObj[pos].player.setVolume(volume);
    }

    public void ApplyAudioAll() {
        float MaxVolume = PlayerObj[4].player == null ? 1f : AudioMaxPreviewVisible;

        for (int i = 0; i < PlayerAccount; i++) {
            SetAudio(i, AudioEnabled[i] ? Math.min(PlayerObj[i].volume, MaxVolume) : 0f);
        }
    }

    public void UpdateSizePosSmall(int pos, boolean animate) {
        PlayerObj[pos].playerView.setLayoutParams(PlayerViewSmallSize[PicturePicturePosition][PicturePictureSize]);
        AnimateSetLayoutParams(PlayerObj[pos].playerView, PlayerViewSmallSize[PicturePicturePosition][PicturePictureSize], animate);
    }

    public void AnimateSetLayoutParams(ViewGroup view, FrameLayout.LayoutParams layout, boolean animate) {
        //Animate the size changes looks odd, the video it self is slow to resize and there is a ghost effect, not noticeable when changing only the position
        if (animate) TransitionManager.beginDelayedTransition(view, PreviewTransition);
        view.setLayoutParams(layout);
    }

    public void SetMultiStreamMainBig(int offset) {
        int i;

        if (offset != 0) {
            PlayerObj tempPlayerObj;

            int i_len = Math.abs(offset);
            int j;
            int j_len = PlayerAccount - 1;

            boolean left = offset > 0;

            for (i = 0; i < i_len; i++) {
                if (left) { //if offset = 1 result 1 2 3 0
                    //Stores the first element of the array
                    tempPlayerObj = PlayerObj[0];

                    for (j = 0; j < j_len; j++) {
                        //Shift element of array by one
                        PlayerObj[j] = PlayerObj[j + 1];
                    }

                    //First element of array will be added to the end
                    PlayerObj[j] = tempPlayerObj;
                } else { // else if offset -1 result 3 0 1 2
                    //Stores the last element of array
                    tempPlayerObj = PlayerObj[3];

                    for (j = j_len; j > 0; j--) {
                        //Shift element of array by one
                        PlayerObj[j] = PlayerObj[j - 1];
                    }

                    //Last element of array will be added to the start of array.
                    PlayerObj[0] = tempPlayerObj;
                }
            }
        }

        for (i = 0; i < PlayerAccount; i++) {
            PlayerObj[i].playerView.setLayoutParams(MultiStreamPlayerViewLayout[i + 4]);

            if (PlayerObj[i].Listener != null) PlayerObj[i].Listener.UpdatePosition(i);
        }

        ApplyAudioAll();
    }

    public void SetMultiStream() {
        for (int i = 0; i < PlayerAccount; i++) {
            PlayerObj[i].playerView.setLayoutParams(MultiStreamPlayerViewLayout[i]);
        }

        PlayerObjUpdateTrackSelector(0, 1);
    }

    public void UnSetMultiStream() {
        ClearPlayer(2);
        ClearPlayer(3);

        if (PicturePicture) {
            updateVideSizePP(isFullScreen);
            ResetPPView();
        } else {
            updateVideSize(isFullScreen);
            PlayerObj[1].playerView.setLayoutParams(PlayerViewSmallSize[PicturePicturePosition][PicturePictureSize]);
        }

        if (!PicturePicture || PlayerObj[0].player == null || PlayerObj[1].player == null) {
            PicturePicture = false;
            ClearPlayer(1);
        }

        PlayerObj[2].playerView.setVisibility(View.GONE);
        PlayerObj[3].playerView.setVisibility(View.GONE);

        PlayerObjUpdateTrackSelector(0, 0);
    }

    private void GetCurrentPosition() {
        CurrentPositionHandler[0].removeCallbacksAndMessages(null);

        CurrentPositionHandler[0].postDelayed(
                () -> {
                    PlayerCurrentPosition = PlayerObj[0].player != null ? PlayerObj[0].player.getCurrentPosition() : 0L;

                    GetCurrentPosition();
                },
                CurrentPositionTimeout
            );
    }

    private void GetCurrentPositionSmall() {
        CurrentPositionHandler[1].removeCallbacksAndMessages(null);

        CurrentPositionHandler[1].postDelayed(
                () -> {
                    SmallPlayerCurrentPosition = PlayerObj[4].player != null ? PlayerObj[4].player.getCurrentPosition() : 0L;

                    GetCurrentPositionSmall();
                },
                CurrentPositionTimeout
            );
    }

    private void ShowNoNetworkWarning() {
        ShowWarningText(getString(R.string.no_network));
        NetworkCheck();
    }

    private void NetworkCheck() {
        MainThreadHandler.postDelayed(
            () -> {
                if (IsStopped) {
                    HideWarningText();
                    return;
                }
                if (Tools.isConnected(this)) {
                    HideWarningText();
                    initializeWebViewEnd();
                } else NetworkCheck();
            },
            250
        );
    }

    //The app page didn't load (GitHub Pages or the connection is down): say so and try the same page
    //again until it does, there is no other host to load the app from
    private void RetryPage() {
        //One failure can be reported more than once
        if (pageRetryPending) return;

        pageLoadFailed = true;
        pageRetryPending = true;
        pageRetryCount++;

        //In place of the WebView own error page
        mWebView.loadUrl("about:blank");
        ShowWarningText(getString(R.string.page_load_failed));
        PostPageRetry();
    }

    private void PostPageRetry() {
        MainThreadHandler.postDelayed(
            () -> {
                if (mWebView == null) return;

                if (IsStopped) {
                    PostPageRetry();
                    return;
                }

                pageRetryPending = false;
                mWebView.loadUrl(AppUrl);
            },
            Math.min(pageRetryCount * 5000L, 30000L)
        );
    }

    private void PageLoaded() {
        if (!pageLoadFailed || pageRetryPending) return;

        pageLoadFailed = false;
        pageRetryCount = 0;
        HideWarningText();
    }

    //Same for the on screen keys page, the main page already tells the user
    private void RetryKeyPage() {
        if (keyPageRetryPending) return;

        keyPageRetryPending = true;
        mWebViewKey.loadUrl("about:blank");
        MainThreadHandler.postDelayed(
            () -> {
                keyPageRetryPending = false;
                if (mWebViewKey != null) mWebViewKey.loadUrl(Constants.KeyPageUrl);
            },
            10000
        );
    }

    private void ShowWarningText(String text) {
        TextView warning = findViewById(R.id.warning);
        warning.setText(text);
        warning.setVisibility(View.VISIBLE);
        warningShowing = true;
    }

    private void HideWarningText() {
        TextView warning = findViewById(R.id.warning);
        warning.setVisibility(View.GONE);
        warningShowing = false;
    }

    private void SetPing() {
        //Ping handler this handler may block the Queue but is very light run it on separated treads
        //So one can un block the other
        PingSDKBool = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O;
        HandlerThread[] runtimeThread = new HandlerThread[PingSDKBool ? 1 : 2];

        for (int i = 0; i < runtimeThread.length; i++) {
            runtimeThread[i] = new HandlerThread("RT" + i);
            runtimeThread[i].start();
            RuntimeHandler[i] = new Handler(runtimeThread[i].getLooper());
        }

        PingRuntime = Runtime.getRuntime();
    }

    private void StartPing() {
        RuntimeHandler[0].removeCallbacksAndMessages(null);
        RuntimeHandler[0].postDelayed(this::CheckPing, 5000);
    }

    private void CheckPing() {
        String TempPing = DoGetPing();
        if (!PingSDKBool) RuntimeHandler[1].removeCallbacksAndMessages(null);

        if (TempPing != null) {
            PingValue = Float.parseFloat(TempPing);
            PingValueAVG += PingValue;
            PingCounter++;
            //Reset error check
            PingErrorCounter = 0L;
            //Prevent clear ShowNoNetworkWarning
            if (warningShowing && !pageLoadFailed) runOnUiThread(this::HideWarningText);
        } else if (!warningShowing && PingWarning && PlayerObj[0].player == null) { //Prevent showing if playing or disabled by user
            PingErrorCounter++;
            if (PingErrorCounter > 3) { //> 0 1 2 3 = 32s... 5 seconds of postDelayed plus 3 seconds of waitFor/postDelayed times 4 = 32s
                PingErrorCounter = 0L;
                runOnUiThread(() -> ShowWarningText(getString(R.string.no_internet)));
                MainThreadHandler.postDelayed(this::HideWarningText, 30000);
            }
        }

        if (!IsStopped) StartPing();
    }

    private void DestroyGetPing() {
        try {
            if (PingProcess != null) {
                PingProcess.destroy();

                Tools.closeQuietly(PingProcess.getInputStream());
                Tools.closeQuietly(PingProcess.getOutputStream());
                Tools.closeQuietly(PingProcess.getErrorStream());
            }
        } catch (Exception ignored) {}
    }

    @SuppressLint("NewApi")
    private String DoGetPing() {
        PingProcess = null;

        try {
            PingProcess = PingRuntime.exec("ping -c 1 api.twitch.tv");

            if (PingSDKBool) {
                if (!PingProcess.waitFor(3, TimeUnit.SECONDS)) {
                    PingProcess.destroy();
                    return null;
                }
            } else {
                RuntimeHandler[1].removeCallbacksAndMessages(null);
                RuntimeHandler[1].postDelayed(this::DestroyGetPing, 3000);
            }

            if (PingProcess.exitValue() == 0) {
                Matcher pingMatcher = TIME_NAME.matcher(Tools.readFullyString(PingProcess.getInputStream()));
                return pingMatcher.find() ? pingMatcher.group(1) : null;
            } else return null;
        } catch (Throwable ignore) {} finally {
            DestroyGetPing();
        }

        return null;
    }

    @Override
    public void onResume() {
        super.onResume();

        if (!IsStopped) {
            return; //Prevent onResume call after startActivityForResult() from OpenExternal()
        }

        appPreferences.put(Constants.PREF_APP_RUNNING, true);
        IsStopped = false;

        if (!WebViewLoaded) return;

        Intent intent = getIntent();
        boolean isChannelIntent = Objects.equals(intent.getAction(), Constants.CHANNEL_INTENT);
        boolean isDeeplinkIntent = Objects.equals(intent.getScheme(), Constants.DEEPLINK_SCHEME);

        //Clear channel intent action to avoid calling the same again
        intent.setAction(null);
        //clear deeplink intent Data to avoid calling the same again
        intent.setData(null);
        setIntent(intent);

        if (Tools.isConnected(this)) {
            if (AlreadyStarted) {
                if (isChannelIntent) {
                    HandleChannelIntent(intent);
                } else if (isDeeplinkIntent) {
                    HandleDeeplinkIntent(intent);
                }
            }

            DoResume(isChannelIntent);
        } else if (AlreadyStarted) {
            ShowNoNetworkResumeWarning(isChannelIntent);
        }

        StopNotificationService();

        if (BuildConfig.DEBUG) {
            Log.i(TAG, "onResume end");
        }

        registerScreenReceiver();
    }

    private void SaveChannelIntent(Intent intent) {
        String IntentObj = intent.getStringExtra(Constants.CHANNEL_OBJ);
        //IntentObj == null the channel content is empty or user clicked on the refresh opt
        LastIntent = IntentObj != null ? IntentObj : String.valueOf(intent.getIntExtra(Constants.CHANNEL_TYPE, 0));
    }

    private void SaveDeeplinkIntent(Intent intent) {
        LastIntent = GetDeeplinkIntent(intent);
    }

    private void HandleDeeplinkIntent(Intent intent) {
        IntentObj = GetDeeplinkIntent(intent);
        Log.i(TAG, "HandleDeeplinkIntent IntentObj " + IntentObj);

        if (IntentObj != null) {
            evaluateJs(mWebView, "smartTwitchTV.Main_onNewIntent(Android.GetIntentObj())");
        }
    }

    private String GetDeeplinkIntent(Intent intent) {
        Uri data = intent.getData();

        if (data == null) {
            return null;
        }

        return new Gson().toJson(new ChannelsUtils.PreviewObj(data.toString(), "DEEPLINK"));
    }

    private void HandleChannelIntent(Intent intent) {
        if (!canRunChannel) return;

        IntentObj = intent.getStringExtra(Constants.CHANNEL_OBJ);

        if (IntentObj != null) {
            evaluateJs(mWebView, "smartTwitchTV.Main_onNewIntent(Android.GetIntentObj())");
        } else {
            RefreshChannel(intent.getIntExtra(Constants.CHANNEL_TYPE, 0), false, this);
            evaluateJs(mWebView, "smartTwitchTV.Main_CheckResume()");
        }
    }

    public void RefreshChannel(int Type, boolean skipToast, Context context) {
        String UserId = Tools.getString(Constants.PREF_USER_ID, null, appPreferences);

        if (!canRunChannel || Type == 0 || !Tools.hasTokens(UserId, appPreferences)) {
            return;
        }

        ChannelHandler.post(() -> {
            try {
                switch (Type) {
                    case Constants.CHANNEL_TYPE_LIVE:
                        ChannelsUtils.StartLive(context, UserId, appPreferences, Constants.CHANNELS_NAMES);
                        break;
                    case Constants.CHANNEL_TYPE_USER_LIVE:
                        ChannelsUtils.SetUserLive(context, UserId, appPreferences, Constants.CHANNELS_NAMES);
                        break;
                    case Constants.CHANNEL_TYPE_FEATURED:
                        ChannelsUtils.StartFeatured(context);
                        break;
                    case Constants.CHANNEL_TYPE_GAMES:
                        ChannelsUtils.StartGames(context, UserId, appPreferences, Constants.CHANNELS_NAMES);
                        break;
                    default:
                        break;
                }
            } catch (Exception e) {
                Tools.recordException(TAG, "RefreshChannel Type" + Type + " Exception ", e);
            }

            if (!skipToast) RefreshChannelToast(Type, context);
        });
    }

    public void RefreshChannelToast(int Type, Context context) {
        if (!canRunChannel || Type == 0) return;

        Toast.makeText(
            context,
            String.format(Locale.US, context.getString(R.string.channel_refreshed), Constants.CHANNELS_NAMES[Type]),
            Toast.LENGTH_LONG
        ).show();

    }

    private void DoResume(boolean skipResumeJS) {
        if (mWebView != null && AlreadyStarted) {
            StartPing();

            if (!skipResumeJS) {
                evaluateJs(mWebView, "smartTwitchTV.Main_CheckResume()");
            }
        }
    }

    private void ShowNoNetworkResumeWarning(boolean skipResumeJS) {
        ShowWarningText(getString(R.string.no_network));
        NetworkResumeCheck(skipResumeJS);
    }

    private void NetworkResumeCheck(boolean skipResumeJS) {
        MainThreadHandler.postDelayed(
            () -> {
                if (Tools.isConnected(this)) {
                    HideWarningText();
                    DoResume(skipResumeJS);
                } else {
                    if (!IsStopped) NetworkResumeCheck(skipResumeJS);
                    else HideWarningText();
                }
            },
            250
        );
    }

    private void ClearWebViewCache(boolean deleteBackground) {
        if (mWebView != null) {
            CookieManager.getInstance().removeAllCookies(null);
            CookieManager.getInstance().flush();
            mWebView.clearCache(true);
            mWebView.clearHistory();

            if (deleteBackground) {
                DeleteHandler.post(() -> Tools.deleteCache(this));
            } else {
                Tools.deleteCache(this);
            }
        }
    }

    private void registerScreenReceiver() {
        try {
            unRegisterScreenReceiver();
            mScreenOffReceiver = new screenOffReceiver();
            this.registerReceiver(mScreenOffReceiver, new IntentFilter(Intent.ACTION_SCREEN_OFF));
        } catch (Exception ignored) {}
    }

    private void unRegisterScreenReceiver() {
        try {
            if (mScreenOffReceiver != null) unregisterReceiver(mScreenOffReceiver);
            mScreenOffReceiver = null;
        } catch (Exception ignored) {}
    }

    public class screenOffReceiver extends BroadcastReceiver {

        @Override
        public void onReceive(Context context, Intent intent) {
            if (Objects.equals(intent.getAction(), Intent.ACTION_SCREEN_OFF)) {
                monStop();
            }
        }
    }

    //This function is called when home key is pressed
    @Override
    public void onStop() {
        super.onStop();
        monStop();
    }

    private void monStop() {
        IsStopped = true;

        appPreferences.put(Constants.PREF_APP_RUNNING, false);

        if (!WebViewLoaded) return;

        unRegisterScreenReceiver();

        updateResumePosition(0); //VOD only uses mainPlayer
        for (int i = 0; i < PlayerAccount; i++) {
            ClearPlayer(i);
        }
        Clear_PreviewPlayer();
        CurrentPositionHandler[0].removeCallbacksAndMessages(null);

        ClearWebViewCache(true);

        //Prevent java timeout and related on background
        if (mWebView != null && AlreadyStarted) {
            evaluateJs(mWebView, "smartTwitchTV.Main_CheckStop()");
        }

        //Clear activity notification check and start background service if enable
        NotificationHandler.removeCallbacksAndMessages(null);
        StartNotificationService(true);

        //Reset status values
        PingValue = 0f;
        PingValueAVG = 0f;
        PingCounter = 0L;

        droppedFrames = 0;
        DroppedFramesTotal = 0L;

        conSpeed = 0f;
        conSpeedAVG = 0f;
        SpeedCounter = 0L;

        netActivity = 0f;
        NetActivityAVG = 0f;
        NetCounter = 0L;

        //Reset the intent to avoid leaks that may happen when the app is killed (force close do to low ram for example)
        //TODO find a way to read a intent after the app was killed
        LastIntent = null;
        Intent intent = getIntent();
        intent.setAction(null);
        setIntent(intent);

        if (BuildConfig.DEBUG) {
            Log.i(TAG, "onStop");
        }
    }

    @Override
    public void onDestroy() {
        requests.close();
        AdPlaylistFilter.setAdReloadListener(null);
        AdPlaylistFilter.setAdHoldListener(null);
        super.onDestroy();
        synchronized (this) {
            if (phoneChatServer != null) phoneChatServer.close();
        }
        if (!AlreadyStarted) return;

        StopNotifications();

        StartNotificationService(true);

        for (int i = 0; i < PlayerAccount; i++) {
            ClearPlayer(i);
        }

        Clear_PreviewPlayer();

        ClearHandlersAndThreads();

        DestroyWebViews();

        if (BuildConfig.DEBUG) {
            Log.i(TAG, "onDestroy");
        }
    }

    //Release pending messages that capture the Activity and quit the HandlerThreads,
    //without this every player restart leaks the handlers, their threads and the Activity
    private void ClearHandlersAndThreads() {
        if (MainThreadHandler != null) MainThreadHandler.removeCallbacksAndMessages(null);
        if (CurrentPositionHandler[0] != null) CurrentPositionHandler[0].removeCallbacksAndMessages(null);
        if (CurrentPositionHandler[1] != null) CurrentPositionHandler[1].removeCallbacksAndMessages(null);
        if (ChannelHandler != null) ChannelHandler.removeCallbacksAndMessages(null);
        if (DeleteHandler != null) DeleteHandler.removeCallbacksAndMessages(null);
        if (SaveBackupJsonHandler != null) SaveBackupJsonHandler.removeCallbacksAndMessages(null);
        for (int i = 0; i < RuntimeHandler.length; i++) {
            if (RuntimeHandler[i] != null) {
                RuntimeHandler[i].removeCallbacksAndMessages(null);
                RuntimeHandler[i].getLooper().quitSafely();
            }
        }
        if (BackGroundThread != null) BackGroundThread.quitSafely();
    }

    private void DestroyWebViews() {
        if (mWebView != null) {
            mWebView.destroy();
            mWebView = null;
        }
        if (mWebViewKey != null) {
            mWebViewKey.destroy();
            mWebViewKey = null;
        }
    }

    public void StopNotifications() {
        NotificationHandler.removeCallbacksAndMessages(null);
        ToastHandler.removeCallbacksAndMessages(null);
        appPreferences.put(Constants.PREF_NOTIFICATION_WILL_END, 0);
    }

    private final Runnable StopNotificationServiceRunnable = () -> Tools.SendNotificationIntent(Constants.ACTION_NOTIFY_STOP, this);

    public void StartNotificationService(Boolean fromBackGround) {
        //closeThisCalled... If the user force close the app using closeThis() the service can't run
        if (appPreferences != null && !closeThisCalled && NotificationUtils.StartNotificationService(appPreferences)) {
            //The app is closing again before the stop of when it opened was sent, it must not end the service started now
            ChannelHandler.removeCallbacks(StopNotificationServiceRunnable);

            Tools.SendNotificationIntent(fromBackGround ? Constants.ACTION_NOTIFY_BACKGROUND_START : Constants.ACTION_NOTIFY_START, this);
        }
    }

    public void StopNotificationService() {
        if (appPreferences != null && NotificationUtils.StartNotificationService(appPreferences)) {
            ChannelHandler.removeCallbacks(StopNotificationServiceRunnable);
            //Let the notifications now showing end first
            ChannelHandler.postDelayed(StopNotificationServiceRunnable, NotificationUtils.NotificationsEndDelay(appPreferences));
        }
    }

    private void InitNotifications(int timeout, Context context) {
        try {
            NotificationHandler.removeCallbacksAndMessages(null);

            NotificationHandler.postDelayed(
                () -> {
                    if (!IsStopped) {
                        RunNotifications(context);
                        InitNotifications(Constants.NOTIFICATION_CHECK_INTERVAL, context);
                    }
                },
                timeout + NotificationUtils.NotificationsEndDelay(appPreferences)
            );
        } catch (Exception e) {
            Tools.recordException(TAG, "InitNotifications e ", e);
        }
    }

    private void RunNotifications(Context context) {
        if (!Tools.isConnected(context)) return;

        String UserId = Tools.getString(Constants.PREF_USER_ID, null, appPreferences);

        if (UserId != null) {
            NotificationUtils.CheckNotifications(UserId, appPreferences, ToastHandler, context);
        } else NotificationHandler.removeCallbacksAndMessages(null);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && !deviceIsTV) {
            hideSystemUI();
        }
    }

    public void hideSystemUI() {
        // Enables regular immersive mode.
        // For "lean back" mode, remove SYSTEM_UI_FLAG_IMMERSIVE.
        // Or for "sticky immersive," replace it with SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        View decorView = getWindow().getDecorView();
        //TODO check deprecation
        decorView.setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY |
            // Set the content to appear under the system bars so that the
            // content doesn't resize when the system bars hide and show.
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE |
            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION |
            View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
            // Hide the nav bar and status bar
            View.SYSTEM_UI_FLAG_HIDE_NAVIGATION |
            View.SYSTEM_UI_FLAG_FULLSCREEN
        );
    }

    //Force close the app
    private void closeThis() {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "closeThis");
        }
        closeThisCalled = true;
        StopNotifications();

        //For some random devices this may crash the app

        try {
            finishAndRemoveTask();
        } catch (Exception e) {
            Tools.recordException(TAG, "closeThis Exception ", e);
        }
    }

    //Minimize the app
    private void minimizeThis() {
        //For some random devices this may crash the app

        try {
            this.moveTaskToBack(true);
        } catch (Exception e) {
            Tools.recordException(TAG, "minimizeThis Exception ", e);
        }
    }

    //https://android-developers.googleblog.com/2009/12/back-and-other-hard-keys-three-stories.html
    //Use back key to kill the app
    @Override
    public boolean onKeyLongPress(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            closeThis();
            return true;
        }

        return super.onKeyLongPress(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && event.isTracking() && !event.isCanceled()) {
            if (isAppUrlPageUrl) {
                // if the call key is being released, AND we are tracking
                // it from an initial key down, AND it is not canceled,
                // then handle it.
                mWebView.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_F2));
                mWebView.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_F2));
            } else {
                //User is on the authentication page or some page that the app provides and press back
                //return to AppUrl
                isAppUrlPageUrl = true;
                LoadUrlWebView(AppUrl);
            }

            return true;
        }

        return super.onKeyUp(keyCode, event);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            // this tells the framework to start tracking for
            // a long press and eventual key up.  it will only
            // do so if this is the first down (not a repeat).
            event.startTracking();
            return true;
        }

        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        //The remote channel rocker tunes channels on the web side (opens the live feed strip,
        //steps focus and auto-tunes once presses settle); delivered only on ACTION_DOWN so
        //holding the key repeats the step and releasing never double-fires
        if (event.getKeyCode() == KeyEvent.KEYCODE_CHANNEL_UP || event.getKeyCode() == KeyEvent.KEYCODE_CHANNEL_DOWN) {
            if (event.getAction() != KeyEvent.ACTION_DOWN) return true;

            LoadUrlWebView(
                "javascript:smartTwitchTV.Play_ChannelStep(" + (event.getKeyCode() == KeyEvent.KEYCODE_CHANNEL_UP ? 1 : -1) + ")"
            );
            return true;
        } //Override key play and pause as those get send to js as KEYCODE_MEDIA_PLAY_PAUSE
        if (event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_PLAY) {
            //Prevent send it up down and up
            if (event.getAction() == KeyEvent.ACTION_DOWN) return true;

            //P for play
            mWebView.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_P));
            mWebView.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_P));
            return true;
        } else if (event.getKeyCode() == KeyEvent.KEYCODE_MEDIA_PAUSE) {
            //Prevent send it up down and up
            if (event.getAction() == KeyEvent.ACTION_DOWN) return true;

            //S for stop/pause
            mWebView.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_S));
            mWebView.dispatchKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_S));
            return true;
        }

        return super.dispatchKeyEvent(event);
    }

    private void evaluateJs(WebView view, String script) {
        if (view == null || script == null) return;
        String js = script.startsWith("javascript:") ? script.substring("javascript:".length()) : script;
        view.evaluateJavascript(js, null);
    }

    public void LoadUrlWebView(String LoadUrlString) {
        if (requests.isClosed()) return;
        requests.post(this::runOnUiThread, () -> {
            if (!requests.isClosed() && mWebView != null) {
                if (LoadUrlString.startsWith("javascript:")) {
                    evaluateJs(mWebView, LoadUrlString);
                } else {
                    requests.navigate();
                    mWebView.loadUrl(LoadUrlString);
                }
            }
        });
    }

    //Android 7.1 and older lack ISRG Root X1/X2, so their WebView rejects the Let's Encrypt chain GitHub Pages serves
    //and the app page never loads. The WebView only exposes the leaf certificate, so open the same host natively,
    //validating chain, dates and hostname against the system roots plus the bundled ISRG roots, and proceed only if
    //that validated server presents the exact leaf the WebView got. Everything else, and every newer device, cancels.
    private void onWebViewSslError(SslErrorHandler handler, SslError error) {
        final byte[] leaf = legacySslErrorLeaf(error);
        final SSLSocketFactory factory = leaf == null ? null : Tools.getLegacySslSocketFactory();
        if (factory == null) {
            handler.cancel();
            return;
        }

        final Uri uri = Uri.parse(error.getUrl());
        new Thread(
            () -> {
                boolean trusted = false;
                try {
                    trusted = LegacyTrust.serverPresentsLeaf(uri.getHost(), uri.getPort(), leaf, factory, 10000);
                } catch (Throwable e) {
                    Tools.recordException(TAG, "onWebViewSslError ", e);
                }
                final boolean proceed = trusted;
                runOnUiThread(() -> {
                    if (proceed) handler.proceed();
                    else handler.cancel();
                });
            },
            "LegacySslCheck"
        ).start();
    }

    @Nullable
    private static byte[] legacySslErrorLeaf(SslError error) {
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.N_MR1 || error == null) return null;

        //Only a missing root qualifies: expired, not yet valid, mismatched or invalid certificates are never retried
        if (
            error.getPrimaryError() != SslError.SSL_UNTRUSTED ||
            error.hasError(SslError.SSL_EXPIRED) ||
            error.hasError(SslError.SSL_NOTYETVALID) ||
            error.hasError(SslError.SSL_IDMISMATCH)
        ) {
            return null;
        }
        if (!Tools.isAllowedWebViewUrl(error.getUrl(), false, false)) return null;

        SslCertificate certificate = error.getCertificate();
        if (certificate == null) return null;

        //SslCertificate.getX509Certificate() is API 29; saveState has carried the DER leaf since API 17
        Bundle state = SslCertificate.saveState(certificate);
        return state == null ? null : state.getByteArray("x509-certificate");
    }

    // A web app that loads all thumbnails content and interact with the player
    private void initializeWebview() {
        mWebView = findViewById(R.id.WebView);
        mWebView.setBackgroundColor(Color.TRANSPARENT);

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        WebSettings websettings = mWebView.getSettings();
        final boolean allowLocalAssets = Constants.PageUrl.startsWith("file:///android_asset/");

        websettings.setJavaScriptEnabled(true);
        websettings.setDomStorageEnabled(true);
        websettings.setAllowFileAccess(allowLocalAssets);
        websettings.setAllowContentAccess(false);
        websettings.setAllowFileAccessFromFileURLs(allowLocalAssets);
        websettings.setAllowUniversalAccessFromFileURLs(allowLocalAssets);
        websettings.setUseWideViewPort(true);
        websettings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        mWebView.clearCache(true);
        mWebView.clearHistory();

        mWebView.addJavascriptInterface(new WebAppInterface(this), "Android");

        //When we request a full url change on authentication key request
        //prevent open it on a external browser
        mWebView.setWebViewClient(
            new WebViewClient() {
                @SuppressWarnings({ "deprecation", "RedundantSuppression" })
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    return !Tools.isAllowedWebViewUrl(url, allowLocalAssets, true);
                }

                @TargetApi(Build.VERSION_CODES.N)
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    if (request == null || request.getUrl() == null) return true;
                    String url = request.getUrl().toString();
                    if (request.isForMainFrame()) {
                        return !Tools.isAllowedWebViewUrl(url, allowLocalAssets, true);
                    }
                    return !(Tools.isAllowedWebViewUrl(url, allowLocalAssets, true) || Tools.isHttpsUrl(url));
                }

                @Override
                public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                    requests.navigate();
                }

                @Override
                public void onPageFinished(WebView view, String url) {
                    if (Objects.equals(url, Constants.PageUrl)) PageLoaded();
                }

                @Override
                public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                    CheckURL(failingUrl);
                }

                @TargetApi(Build.VERSION_CODES.M)
                @Override
                public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    CheckURL(request.getUrl().toString());
                }

                //TODO onReceivedError may not always work but onReceivedHttpError does, find a older API workaround
                @TargetApi(Build.VERSION_CODES.M)
                @Override
                public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                    CheckURL(request.getUrl().toString());
                }

                @Override
                public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                    onWebViewSslError(handler, error);
                }

                void CheckURL(String url) {
                    if (Objects.equals(url, Constants.PageUrl)) RetryPage();
                }
            }
        );

        if (Tools.isConnected(this)) initializeWebViewEnd();
        else ShowNoNetworkWarning();

        mWebView.requestFocus();
    }

    private void initializeWebViewEnd() {
        //Run on screen key and notification on a separated WebView
        if (!deviceIsTV) initializeWebViewKey();
        else {
            mWebViewKey = findViewById(R.id.WebViewKey);
            mWebViewKey.setVisibility(View.GONE);
        }
        AppUrl = Constants.PageUrl;
        mWebView.loadUrl(AppUrl);
        WebViewLoaded = true;
        mWebView.requestFocus();

        //The recommendation is to start this on BroadcastReceiver action ACTION_INITIALIZE_PROGRAMS
        //But that process is bugged the BroadcastReceiver gets called too many times some times 3 plus under a second after the
        //app gets installed... so do it here, as is a better option as the user will not get the default channel added unless the app is opened
        if (canRunChannel) {
            ChannelHandler.postDelayed(
                () -> {
                    if (ChannelsUtils.isJobServiceNotSchedule(this)) {
                        ChannelsUtils.scheduleSyncingChannel(this);
                    } else {
                        try {
                            ChannelsUtils.UpdateAllChannels(this, appPreferences, Constants.CHANNELS_NAMES);
                        } catch (Exception e) {
                            Tools.recordException(TAG, "UpdateAllChannels Exception ", e);
                        }
                    }
                },
                3000
            );
        }

        StartPing();
    }

    private void initializeWebViewKey() {
        mWebViewKey = findViewById(R.id.WebViewKey);
        mWebViewKey.setBackgroundColor(Color.TRANSPARENT);

        if (BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        WebSettings websettings = mWebViewKey.getSettings();
        final boolean allowKeyLocalAssets = Constants.KeyPageUrl.startsWith("file:///android_asset/");

        websettings.setJavaScriptEnabled(true);
        websettings.setDomStorageEnabled(true);
        websettings.setAllowFileAccess(allowKeyLocalAssets);
        websettings.setAllowContentAccess(false);
        websettings.setAllowFileAccessFromFileURLs(allowKeyLocalAssets);
        websettings.setAllowUniversalAccessFromFileURLs(allowKeyLocalAssets);
        websettings.setUseWideViewPort(true);
        websettings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        mWebViewKey.clearCache(true);
        mWebViewKey.clearHistory();

        mWebViewKey.addJavascriptInterface(new WebAppInterface(this), "Android");

        //When we request a full url change on authentication key request
        //prevent open it on a external browser
        mWebViewKey.setWebViewClient(
            new WebViewClient() {


                @SuppressWarnings({ "deprecation", "RedundantSuppression" })
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    return !Tools.isAllowedWebViewUrl(url, allowKeyLocalAssets, false);
                }

                @TargetApi(Build.VERSION_CODES.N)
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    if (request == null || request.getUrl() == null) return true;
                    return !Tools.isAllowedWebViewUrl(request.getUrl().toString(), allowKeyLocalAssets, false);
                }

                @Override
                public boolean shouldOverrideKeyEvent(WebView view, KeyEvent event) {
                    //because this WebView in on top key will be dispatched here
                    //Main WebView must handle all the keys
                    runOnUiThread(() -> mWebView.dispatchKeyEvent(event));
                    //If return true, WebView will not handle the key event
                    return true;
                }

                @Override
                public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                    CheckURL(failingUrl);
                }

                @TargetApi(Build.VERSION_CODES.M)
                @Override
                public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    CheckURL(request.getUrl().toString());
                }

                @TargetApi(Build.VERSION_CODES.M)
                @Override
                public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                    CheckURL(request.getUrl().toString());
                }

                @Override
                public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                    onWebViewSslError(handler, error);
                }

                void CheckURL(String url) {
                    if (Objects.equals(url, Constants.KeyPageUrl)) RetryKeyPage();
                }
            }
        );

        mWebViewKeyIsShowing = true;
        mWebViewKey.loadUrl(Constants.KeyPageUrl);
    }

    public void mSetQuality(int position) {
        if (PlayerObj[0].trackSelector != null) {
            IsInAutoMode = position == -1;

            if (IsInAutoMode) {
                PlayerObjUpdateTrackSelector(0, 0);

                return;
            }

            MappingTrackSelector.MappedTrackInfo mappedTrackInfo = PlayerObj[0].trackSelector.getCurrentMappedTrackInfo();

            if (mappedTrackInfo != null) {
                for (int rendererIndex = 0; rendererIndex < mappedTrackInfo.getRendererCount(); rendererIndex++) {
                    if (mappedTrackInfo.getRendererType(rendererIndex) == C.TRACK_TYPE_VIDEO) {
                        TrackSelectionParameters.Builder builder = PlayerObj[0].trackSelector.getParameters().buildUpon();

                        builder.setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false);
                        builder.clearOverridesOfType(C.TRACK_TYPE_VIDEO);

                        if (position < mappedTrackInfo.getTrackGroups(rendererIndex).get(/* groupIndex */0).length) { // else auto quality
                            builder.addOverride(new TrackSelectionOverride(mappedTrackInfo.getTrackGroups(rendererIndex).get(0), position)); //getTrackGroups.get(0) as the length of trackGroups in trackGroupArray is always 1
                        }

                        PlayerObj[0].trackSelector.setParameters(builder.build());
                        break;
                    }
                }
            }
        }
    }

    public void setEnabledQualities(int position) {
        if (PlayerObj[position].trackSelector != null) {
            MappingTrackSelector.MappedTrackInfo mappedTrackInfo = PlayerObj[position].trackSelector.getCurrentMappedTrackInfo();

            if (mappedTrackInfo != null) {
                for (int rendererIndex = 0; rendererIndex < mappedTrackInfo.getRendererCount(); rendererIndex++) {
                    if (mappedTrackInfo.getRendererType(rendererIndex) == C.TRACK_TYPE_VIDEO) {
                        TrackSelectionParameters.Builder builder =
                            trackSelectorParameters[PlayerObj[position].trackSelectorParametersPosition].buildUpon();

                        builder.setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false);
                        builder.clearOverridesOfType(C.TRACK_TYPE_VIDEO);

                        TrackGroupArray trackGroupArray = mappedTrackInfo.getTrackGroups(rendererIndex);
                        if (trackGroupArray.length > 0) {
                            int MaxBitrate = PlayerBitrate[PlayerObj[position].trackSelectorParametersPosition];
                            int MaxResolution = PlayerResolution[PlayerObj[position].trackSelectorParametersPosition];

                            ArrayList<Integer> result = new ArrayList<>();
                            Format format;
                            TrackGroup groupIndex = trackGroupArray.get(0);
                            int groupIndex_len = groupIndex.length;
                            boolean add;
                            String[] BLACKLISTED_QUALITIES_LOWER_UPER = null;

                            for (int trackIndex = 0; trackIndex < groupIndex_len; trackIndex++) {
                                format = groupIndex.getFormat(trackIndex);
                                add = true;

                                if (format.bitrate <= MaxBitrate && format.height <= MaxResolution) {
                                    for (String value : BLACKLISTED_QUALITIES) {
                                        BLACKLISTED_QUALITIES_LOWER_UPER = value.split("-"); //'4200-4600', '1700-2200', '1500-1700', '1400-1500', '1000-1100', '900-1000', '700-800', '400-500', '300-400'

                                        if (
                                            format.height > Integer.parseInt(BLACKLISTED_QUALITIES_LOWER_UPER[0]) &&
                                            format.height < Integer.parseInt(BLACKLISTED_QUALITIES_LOWER_UPER[1])
                                        ) {
                                            add = false;
                                            break;
                                        }
                                    }

                                    if (add) {
                                        result.add(trackIndex);
                                    }
                                }
                            }

                            int len = result.size();
                            //prevent block it all
                            if (len >= groupIndex_len) len = groupIndex_len - 1;

                            if (len > 0) {
                                List<Integer> ret = new ArrayList<>();

                                for (int i = 0; i < len; i++) {
                                    ret.add(result.get(i));
                                }

                                builder.addOverride(new TrackSelectionOverride(mappedTrackInfo.getTrackGroups(rendererIndex).get(0), ret)); //getTrackGroups.get(0) as the length of trackGroups in trackGroupArray is always 1
                            }
                        }

                        PlayerObj[position].trackSelector.setParameters(builder.build());
                        break;
                    }
                }
            }
        }
    }

    public void PlayerEventListenerCheckCounter(int position, int fail_type, int errorCode) {
        PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);

        if (BuildConfig.DEBUG) {
            Log.i(
                TAG,
                "PlayerEventListenerCheckCounter position " +
                position +
                " PlayerObj[position].CheckCounter " +
                PlayerObj[position].CheckCounter +
                " fail_type " +
                fail_type +
                " errorCode " +
                errorCode
            );
        }

        //Pause to things run smother and prevent odd behavior during the checks
        if (PlayerObj[position].player != null) {
            PlayerObj[position].player.setPlayWhenReady(false);
        }

        //The ad filter's freeze frame stalls the player or gets its playlist reported as stuck.
        //That is an ad break, not a dead stream: reset the player without counting a failure.
        //A stream that ends during the break still ends: its playlist gets an end mark (kept in
        //the freeze) or fails to load (no freeze served, so failures count again)
        if (PlayerObj[position].adHold || AdPlaylistFilter.isAdFreezeActive()) {
            if (BuildConfig.DEBUG) {
                Log.i(TAG, "PlayerEventListenerCheckCounter ad freeze, not counted position " + position + " adHold " + PlayerObj[position].adHold);
            }

            PlayerEventListenerCheckCounterEnd(position);
            return;
        }

        PlayerObj[position].CheckCounter++;

        if (position < 4) {
            //Main players

            if (PlayerObj[position].CheckCounter == 1) { //first check just reset
                PlayerEventListenerCheckCounterEnd(position);
            } else if (PlayerObj[position].CheckCounter < 4) {
                if (
                    (PlayerObj[position].isScreenPreview || !CheckSource || IsInAutoMode || MultiStreamEnable || PicturePicture) && //General reset only cases
                    (PlayerObj[position].isScreenPreview || PlayerObj[position].Type < 3)
                ) { //If is clip always call js unless in screen preview
                    PlayerEventListenerCheckCounterEnd(position);
                } else {
                    LoadUrlWebView("javascript:smartTwitchTV.Play_PlayerCheck(" + PlayerObj[position].Type + "," + errorCode + ")");
                }
            } else { // CheckCounter == 3 Give up internet is probably down or something related
                PlayerEventListenerClear(position, fail_type, errorCode);
            }
        } else {
            //Preview player

            if (PlayerObj[position].CheckCounter < 4) {
                PlayerEventListenerCheckCounterEnd(position);
            } else {
                Clear_PreviewPlayer();
                LoadUrlWebView("javascript:smartTwitchTV.Play_CheckIfIsLiveClean(" + fail_type + "," + errorCode + ")");
            }
        }
    }

    //The media playlist path a live player is on, the key of the ad filter's live edge holds
    private String AdHoldPlaylistPath(int position) {
        if (PlayerObj[position].player == null || PlayerObj[position].Type != 1) return null;

        Object manifest = PlayerObj[position].player.getCurrentManifest();
        if (!(manifest instanceof HlsManifest)) return null;

        return Uri.parse(((HlsManifest) manifest).mediaPlaylist.baseUri).getPath();
    }

    //A live player ran dry because an ad break holds its live edge (ads stripped from the window end,
    //or the freeze frame). Pause it on the last frame: left playing, the stall checks and stuck playlist
    //errors reset it and each reset replays the last seconds of live content, again and again until the
    //break ends. Paused, it waits silently and the hold check resumes it at the live edge afterwards
    private void AdHoldStart(int position) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "AdHoldStart position " + position);
        }

        PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);
        PlayerObj[position].adHoldSource = PlayerObj[position].mediaSources;
        PlayerObj[position].player.setPlayWhenReady(false);
        AdHoldSet(position, true);

        AdHoldScheduleCheck();
    }

    //Every hold change goes through here: the web side answers with the label text for a held picture
    private void AdHoldSet(int position, boolean held) {
        if (PlayerObj[position].adHold == held) return;

        PlayerObj[position].adHold = held;
        if (!held) AdHoldLabelSet(position, null);
        LoadUrlWebView("javascript:smartTwitchTV.Play_AdHoldChanged(" + position + "," + held + ")");
    }

    private final TextView[] AdHoldLabels = new TextView[PlayerAccountPlus];
    //The text the web side sent for a held player. While the player is held its label shows it
    //with the seconds left in the ad break, updated once a second (see AdHoldTick)
    private final String[] AdHoldLabelText = new String[PlayerAccountPlus];

    //The ads in progress label, drawn in the player view's overlay: a grid preview plays above the
    //WebView, so the web side cannot draw over it. The text comes from the web side (translated)
    private void AdHoldLabelSet(int position, String text) {
        if (position < 0 || position >= PlayerAccountPlus || PlayerObj[position] == null) return;

        AdHoldLabelText[position] = text;

        boolean show = text != null && !text.isEmpty() && PlayerObj[position].adHold;
        TextView label = AdHoldLabels[position];

        if (!show) {
            if (label != null) label.setVisibility(View.GONE);
            AdHoldTickStop();
            return;
        }

        FrameLayout overlay = PlayerObj[position].playerView.getOverlayFrameLayout();
        if (overlay == null) return;

        if (label == null || label.getParent() != overlay) {
            if (label != null && label.getParent() != null) ((ViewGroup) label.getParent()).removeView(label);

            label = new TextView(this);
            label.setTextColor(Color.parseColor("#f5f1fa"));
            label.setSingleLine(true);

            GradientDrawable background = new GradientDrawable();
            background.setColor(Color.parseColor("#e61e1b25"));
            label.setBackground(background);

            overlay.addView(label, new FrameLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.START));
            AdHoldLabels[position] = label;
        }

        //Sized from the picture: a grid card or the full screen player
        int height = PlayerObj[position].playerView.getHeight();
        float textSize = Math.max(16, Math.min(32, height * 0.075f));
        int padV = Math.round(textSize * 0.3f);
        int padH = Math.round(textSize * 0.7f);
        int margin = Math.round(textSize * 0.6f);

        label.setTextSize(TypedValue.COMPLEX_UNIT_PX, textSize);
        label.setPadding(padH, padV, padH, padV);
        ((GradientDrawable) label.getBackground()).setCornerRadius(textSize * 0.3f);

        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) label.getLayoutParams();
        params.setMargins(margin, margin, margin, margin);
        label.setLayoutParams(params);

        label.setText(AdHoldLabelWithBreak(position));
        label.setVisibility(View.VISIBLE);

        AdHoldTickStart();
    }

    //The label of a held player: the web side's text, then the seconds left in its ad break once
    //Twitch declares how long the break lasts ("Ads In Progress · 87s")
    private String AdHoldLabelWithBreak(int position) {
        String text = AdHoldLabelText[position];

        long remainingMs = AdPlaylistFilter.getAdBreakRemainingMs(AdHoldPlaylistPath(position));
        if (remainingMs < 0) return text;

        return text + " · " + Math.max(1, (remainingMs + 999) / 1000) + "s";
    }

    private final Runnable AdHoldTickRunnable = this::AdHoldTick;

    //The seconds left only run while a player is held
    private void AdHoldTickStart() {
        MainThreadHandler.removeCallbacks(AdHoldTickRunnable);
        MainThreadHandler.postDelayed(AdHoldTickRunnable, 1000);
    }

    private void AdHoldTickStop() {
        for (int i = 0; i < PlayerAccountPlus; i++) {
            if (PlayerObj[i] != null && PlayerObj[i].adHold) return;
        }

        MainThreadHandler.removeCallbacks(AdHoldTickRunnable);
    }

    private void AdHoldTick() {
        boolean anyHeld = false;

        for (int i = 0; i < PlayerAccountPlus; i++) {
            if (PlayerObj[i] == null || !PlayerObj[i].adHold || PlayerObj[i].player == null) continue;

            anyHeld = true;

            String text = AdHoldLabelText[i];
            TextView label = AdHoldLabels[i];
            if (text == null || text.isEmpty() || label == null) continue;

            label.setText(AdHoldLabelWithBreak(i));
        }

        if (anyHeld) MainThreadHandler.postDelayed(AdHoldTickRunnable, 1000);
    }

    private final Runnable AdHoldCheckRunnable = this::AdHoldCheck;

    //A stall must last this long before the hold pauses the player: a short rebuffer while the ads are
    //only at the window end is not the break yet, a few seconds of live content may still arrive
    private static final long AD_HOLD_STALL_MS = 1000;

    //Target measured back from the live window end, independent of playlist length.
    private volatile long adShieldTargetMs = 10000;
    private static final long AD_SHIELD_MARGIN_MS = 2000;
    private static final float AD_SHIELD_REARM_SPEED = 0.95f;

    //Pause once the player is still stuck in buffering after AD_HOLD_STALL_MS on a held playlist. Posted on
    //the player's CheckHandler, so reaching READY or a release cancels it
    private void AdHoldStartIfDry(int position) {
        PlayerObj[position].CheckHandler.postDelayed(
                () -> {
                    if (
                        PlayerObj[position].player != null &&
                        !PlayerObj[position].adHold &&
                        PlayerObj[position].player.getPlaybackState() == Player.STATE_BUFFERING &&
                        PlayerObj[position].player.getPlayWhenReady() &&
                        AdPlaylistFilter.isAdHoldActive(AdHoldPlaylistPath(position))
                    ) {
                        AdHoldStart(position);
                    }
                },
                AD_HOLD_STALL_MS
            );
    }

    //A ready player that would play a preroll (see AdPlaylistFilter.isAdPrerollActive): not dry like a
    //midroll hold, so it has to be paused right away
    private boolean AdPrerollShouldHold(int position) {
        return (
            PlayerObj[position].player != null &&
            !PlayerObj[position].adHold &&
            PlayerObj[position].player.getPlaybackState() == Player.STATE_READY &&
            PlayerObj[position].player.getPlayWhenReady() &&
            AdPlaylistFilter.isAdPrerollActive(AdHoldPlaylistPath(position))
        );
    }

    //Also a fallback for a hold end that is never notified (playlist requests failing, a paused player
    //that stopped refreshing): a hold not served for a few seconds is over
    private void AdHoldScheduleCheck() {
        MainThreadHandler.removeCallbacks(AdHoldCheckRunnable);
        MainThreadHandler.postDelayed(AdHoldCheckRunnable, 5000);
    }

    private void AdHoldCheck() {
        //Stopped players are released, the web side restarts them on resume
        if (IsStopped) return;

        boolean anyHeld = false;

        for (int i = 0; i < PlayerAccountPlus; i++) {
            if (PlayerObj[i] == null) continue;

            if (PlayerObj[i].player == null) {
                AdHoldSet(i, false);
                continue;
            }

            boolean held = AdPlaylistFilter.isAdHoldActive(AdHoldPlaylistPath(i));

            if (PlayerObj[i].adHold) {
                if (held) anyHeld = true;
                else AdHoldEnd(i);
            } else if (AdPrerollShouldHold(i)) {
                //Already playing when the preroll hold was reported
                AdHoldStart(i);
                anyHeld = true;
            } else if (held && PlayerObj[i].player.getPlaybackState() == Player.STATE_BUFFERING) {
                //Already buffering when the hold started
                AdHoldStartIfDry(i);
            }
        }

        if (anyHeld) AdHoldScheduleCheck();
        else MainThreadHandler.removeCallbacks(AdHoldCheckRunnable);
    }

    //The break is over, restart past it: the paused position is long gone from the window
    private void AdHoldEnd(int position) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "AdHoldEnd position " + position);
        }

        AdHoldSet(position, false);

        updateResumePosition(position);

        //Start on the first live segment past the ads, not on the lead in of the break that was
        //seen already. Read before the release, it comes from the player's current playlist
        long resumeOffsetMs = AdPlaylistFilter.getResumeOffsetMs(AdHoldPlaylistPath(position));
        PlayerObj[position].adResumeOffsetMs = resumeOffsetMs < 0 ? C.TIME_UNSET : resumeOffsetMs;

        SimpleReleasePlayer(position);
        SetupPlayer(position);
    }

    //Where a player starts. Its resume position, or for a live main player what the ad filter
    //wants: after an ad hold the first live segment past the ads (see AdHoldEnd), otherwise with
    //the ad shield on at the requested distance from live (see AdShieldStart)
    private long AdStartPositionMs(int position) {
        PlayerObj[position].adShieldStartPending = false;
        //A reset during an ad hold stays paused on the first frame of the freeze playlist (see
        //SetupPlayer), a single segment: there is nothing to start past its head for
        if (PlayerObj[position].adHold) return C.TIME_UNSET;

        long resumeOffsetMs = PlayerObj[position].adResumeOffsetMs;
        PlayerObj[position].adResumeOffsetMs = C.TIME_UNSET;

        if (resumeOffsetMs != C.TIME_UNSET) return resumeOffsetMs;

        PlayerObj[position].adShieldStartPending = PlayerObj[position].ResumePosition == C.TIME_UNSET && AdShieldApplies(position);
        return PlayerObj[position].ResumePosition;
    }

    //Only the first real HLS timeline knows the window length. Never seek on later
    //refreshes, during a hold, or over the explicit post-break resume offset.
    private void AdShieldStart(int position) {
        if (!PlayerObj[position].adShieldStartPending || PlayerObj[position].player == null) return;
        long duration = PlayerObj[position].player.getDuration();
        if (duration <= 0) return;
        PlayerObj[position].adShieldStartPending = false;
        if (AdShieldApplies(position) && !PlayerObj[position].adHold) {
            PlayerObj[position].player.seekTo(Math.max(0L, duration - adShieldTargetMs));
        }
    }

    //The ad filter can no longer hide a midroll on a playlist: ask the web side to reload the
    //stream, the reload re-requests the token which often comes back ad free. Only for the main
    //players, a preview hitting ads must not reload the stream being watched
    private void AdReloadRequest() {
        if (IsStopped) return;

        for (int i = 0; i < PlayerAccount; i++) {
            if (PlayerObj[i].player != null && AdPlaylistFilter.isAdHoldActive(AdHoldPlaylistPath(i))) {
                LoadUrlWebView("javascript:smartTwitchTV.Play_AdBlockReload()");
                return;
            }
        }
    }

    //Keeps the buffer of a shielded player deep. One that got back near the live edge, after a
    //freeze that outlasted its buffer or as a preview taken over as the main player, plays slightly
    //slower until adShieldTargetMs of stream is buffered ahead again, then at normal speed
    private final Runnable AdShieldTickRunnable = this::AdShieldTick;

    private void AdShieldScheduleTick() {
        MainThreadHandler.removeCallbacks(AdShieldTickRunnable);
        MainThreadHandler.postDelayed(AdShieldTickRunnable, 5000);
    }

    private void AdShieldTick() {
        if (IsStopped) return;

        boolean again = false;

        for (int i = 0; i < PlayerAccount; i++) {
            if (!AdShieldApplies(i) || PlayerObj[i].player == null) continue;

            again = true;

            //Paused by the user or held by an ad break the buffer grows on its own, and a speed the
            //web side asked for stays as it is
            if (PlayerObj[i].adHold || !PlayerObj[i].player.getPlayWhenReady() || PlayerObj[i].playbackSpeed != 1f) {
                AdShieldSlow(i, false);
                continue;
            }

            long bufferedMs = PlayerObj[i].player.getBufferedPosition() - PlayerObj[i].player.getCurrentPosition();

            //A buffer that grew since the last tick is still loading (a player that just started,
            //or a slow moment on the line), slowing it down now would only hold it back
            boolean loading = bufferedMs > PlayerObj[i].adShieldBufferedMs + 1000;

            PlayerObj[i].adShieldBufferedMs = bufferedMs;

            if (loading) continue;

            //Allow a segment of variation as the live window advances.
            if (bufferedMs >= adShieldTargetMs) AdShieldSlow(i, false);
            else if (bufferedMs < Math.max(adShieldTargetMs / 2, adShieldTargetMs - AD_SHIELD_MARGIN_MS)) AdShieldSlow(i, true);
        }

        if (again) MainThreadHandler.postDelayed(AdShieldTickRunnable, 5000);
    }

    private void AdShieldSlow(int position, boolean slow) {
        if (PlayerObj[position].adShieldSlowed == slow) return;

        PlayerObj[position].adShieldSlowed = slow;

        if (BuildConfig.DEBUG) {
            Log.i(TAG, "AdShield position " + position + (slow ? " rebuilding its buffer at " + AD_SHIELD_REARM_SPEED : " back at normal speed"));
        }

        if (PlayerObj[position].player != null) PlayerObj[position].player.setPlaybackParameters(
            new PlaybackParameters(slow ? AD_SHIELD_REARM_SPEED : 1f)
        );
    }

    //First check only reset the player as it may be stuck
    public void PlayerEventListenerCheckCounterEnd(int position) {
        if (BuildConfig.DEBUG) {
            Log.i(
                TAG,
                "PlayerEventListenerCheckCounterEnd position " +
                position +
                " PlayerObj[position].CheckCounter " +
                PlayerObj[position].CheckCounter +
                " Type " +
                PlayerObj[position].Type
            );
        }

        updateResumePosition(position);

        //Simple release to make sure player is reset before start a new playback
        SimpleReleasePlayer(position);
        SetupPlayer(position);
    }

    public void PlayerEventListenerClear(int position, int fail_type, int errorCode) {
        if (BuildConfig.DEBUG) {
            Log.i(TAG, "PlayerEventListenerClear position " + position + " fail_type " + fail_type + " errorCode " + errorCode);
        }
        String WebViewLoad;

        if (position < 4) {
            //Main players

            hideLoading(5);
            hideLoading(position);

            if (MultiStreamEnable) {
                ClearPlayer(position);
                WebViewLoad = "Play_MultiEnd(" + position + "," + fail_type + "," + errorCode + ")";
            } else if (PicturePicture) {
                ClearPlayer(position);
                WebViewLoad = "PlayExtra_End(" + (position == 0) + "," + fail_type + "," + errorCode + ")";
            } else if (PlayerObj[position].isScreenPreview) {
                ClearPlayer(position);
                WebViewLoad = "Play_CheckIfIsLiveClean(" + fail_type + "," + errorCode + ")";
            } else {
                //Don't call ClearPlayer so Play_PanelEndStart works as intend
                WebViewLoad = "Play_PannelEndStart(" + PlayerObj[position].Type + "," + fail_type + "," + errorCode + ")";
            }
        } else {
            //Preview player

            Clear_PreviewPlayer();
            WebViewLoad = "Play_CheckIfIsLiveClean(" + fail_type + "," + errorCode + ")";
            ApplyAudioAll();
        }

        LoadUrlWebView("javascript:smartTwitchTV." + WebViewLoad);
    }

    //TO understand better the use of it WebAppInterface function is used check the file app/specific/Android.js
    @SuppressWarnings({ "unused", "RedundantSuppression" })
    public class WebAppInterface {

        final Context mWebViewContext;

        /**
         * Instantiate the interface and set the context
         */
        WebAppInterface(Context context) {
            mWebViewContext = context;
        }

        @JavascriptInterface
        public String GetIntentObj() {
            return IntentObj;
        }

        @JavascriptInterface
        public String GetLastIntentObj() {
            String tempLastIntent = LastIntent;
            LastIntent = null;

            return tempLastIntent;
        }

        @JavascriptInterface
        public void mCheckRefreshToast(int type) {
            RefreshChannelToast(type, mWebViewContext);
        }

        @JavascriptInterface
        public void mCheckRefresh(int type) {
            RefreshChannel(type, true, mWebViewContext);
        }

        @JavascriptInterface
        public void SetLanguage(String lang) {
            Tools.SetLanguage(mWebViewContext, lang);
        }

        @JavascriptInterface
        public String mPageUrl() {
            return AppUrl;
        }

        @JavascriptInterface
        public void mloadUrl(String url) {
            loadUrlInternal(url);
        }

        void loadUrlInternal(String url) {
            boolean allowLocalAssets = Constants.PageUrl.startsWith("file:///android_asset/");
            if (!Tools.isAllowedWebViewUrl(url, allowLocalAssets, true)) {
                Tools.recordException(
                    TAG,
                    "loadUrlInternal blocked disallowed URL: " + url,
                    new IllegalArgumentException("Disallowed WebView URL")
                );
                return;
            }
            isAppUrlPageUrl = url.contains(AppUrl);
            LoadUrlWebView(url);
        }

        @JavascriptInterface
        public void CleanAndLoadUrl(String url) {
            boolean allowLocalAssets = Constants.PageUrl.startsWith("file:///android_asset/");
            if (!Tools.isAllowedWebViewUrl(url, allowLocalAssets, true)) {
                Tools.recordException(
                    TAG,
                    "CleanAndLoadUrl blocked disallowed URL: " + url,
                    new IllegalArgumentException("Disallowed WebView URL")
                );
                return;
            }
            requests.post(PlayerActivity.this::runOnUiThread, () -> {
                requests.navigate();
                ClearWebViewCache(false);
                mWebView.loadUrl(url);
            });
        }

        @JavascriptInterface
        public void mshowLoading(boolean show) {
            runOnUiThread(() -> {
                if (show) showLoading();
                else hideLoading(5);
            });
        }

        @JavascriptInterface
        public void SetAdHoldLabel(int position, String text) {
            runOnUiThread(() -> AdHoldLabelSet(position, text));
        }

        @JavascriptInterface
        public void mshowLoadingBottom(boolean show) {
            runOnUiThread(() -> {
                if (show) showLoadingButtonDialog();
                else hideLoading(6);
            });
        }

        @JavascriptInterface
        public void mclose(boolean close) {
            runOnUiThread(() -> {
                if (close) closeThis();
                else minimizeThis();
            });
        }

        @JavascriptInterface
        public void showToast(String toast) {
            runOnUiThread(() -> Toast.makeText(mWebViewContext, toast, Toast.LENGTH_LONG).show());
        }

        @JavascriptInterface
        public void OpenExternal(String url) {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(Uri.parse(url), "video/*");

                if (intent.resolveActivity(getPackageManager()) != null) {
                    startActivityForResult(intent, 101);
                } else {
                    Toast.makeText(mWebViewContext, getString(R.string.external_player_fail), Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public void OpenURL(String url) {
            runOnUiThread(() -> {
                try { //Some device have a browser but don't allow intent to call it
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));

                    if (intent.resolveActivity(getPackageManager()) != null) {
                        startActivityForResult(intent, 102);
                        return;
                    }
                } catch (Throwable e) {
                    Tools.recordException(TAG, "OpenURL Exception ", e);
                }

                loadUrlInternal(url);
            });
        }

        @JavascriptInterface
        public boolean isConnected() {
            return Tools.isConnected(mWebViewContext);
        }

        @JavascriptInterface
        public boolean isKeyboardConnected() {
            return getResources().getConfiguration().keyboard == Configuration.KEYBOARD_QWERTY;
        }

        @JavascriptInterface
        public void KeyboardCheckAndHIde() {
            runOnUiThread(() -> {
                if (getResources().getConfiguration().keyboard == Configuration.KEYBOARD_QWERTY) {
                    Tools.hideKeyboardFrom(mWebViewContext, mWebView);
                }
            });
        }

        @JavascriptInterface
        public void hideKeyboardFrom() {
            runOnUiThread(() -> Tools.hideKeyboardFrom(mWebViewContext, mWebView));
        }

        @JavascriptInterface
        public void AvoidClicks(boolean Avoid) {
            if (deviceIsTV) return;

            runOnUiThread(() -> {
                if (Avoid) {
                    mWebViewKeyIsShowing = false;
                    mWebViewKey.setVisibility(View.GONE);
                    mWebView.requestFocus();
                } else {
                    mWebViewKeyIsShowing = true;
                    mWebViewKey.setVisibility(View.VISIBLE);
                    mWebViewKey.requestFocus();
                }
            });
        }

        @JavascriptInterface
        public void initbodyClickSet() {
            if (deviceIsTV) return;

            runOnUiThread(() -> {
                mWebViewKeyIsShowing = true;
                mWebViewKey.setVisibility(View.VISIBLE);
                mWebViewKey.requestFocus();
                evaluateJs(mWebViewKey, "Extrapage.initbodyClickSet()");
            });
        }

        @JavascriptInterface
        public void SetKeysOpacity(int Opacity) {
            if (deviceIsTV) return;
            runOnUiThread(() -> evaluateJs(mWebViewKey, "Extrapage.Set_dpad_opacity(" + Opacity + ")"));
        }

        @JavascriptInterface
        public void SetKeysPosition(int Position) {
            if (deviceIsTV) return;
            runOnUiThread(() -> evaluateJs(mWebViewKey, "Extrapage.Set_dpad_position(" + Position + ")"));
        }

        @JavascriptInterface
        public boolean WebViewKeyIsShowing() {
            return deviceIsTV || mWebViewKeyIsShowing;
        }

        @JavascriptInterface
        public void showKeyboardFrom() {
            runOnUiThread(() -> Tools.showKeyboardFrom(mWebViewContext, mWebView));
        }

        @JavascriptInterface
        public void SetCheckSource(boolean mCheckSource) {
            CheckSource = mCheckSource;
        }

        @JavascriptInterface
        public void SetAdFilter(boolean enable) {
            AdPlaylistFilter.setEnabled(enable);
        }

        @JavascriptInterface
        public void SetAdShieldSeconds(int seconds) {
            adShieldTargetMs = Math.max(1, Math.min(30, seconds)) * 1000L;
        }

        @JavascriptInterface
        public void SetAdShield(boolean enable) {
            mAdShield = enable;
        }

        @JavascriptInterface
        public String GetPhoneChatUrl() {
            return getPhoneChatServer().getUrl();
        }

        @JavascriptInterface
        public void SetPhoneChatChannel(String login) {
            getPhoneChatServer().setChannel(login);
        }

        @JavascriptInterface
        public void AddPhoneChatHistory(String channel, String payload) {
            getPhoneChatServer().addHistory(channel, payload);
        }


        @JavascriptInterface
        public void SetDebugLog(boolean enable) {
            appPreferences.put(Constants.PREF_DEBUG_LOGS, enable);
            DebugLogServer.setEnabled(mWebViewContext, enable);
        }

        @JavascriptInterface
        public String GetDebugLogToken() {
            return DebugLogServer.getAuthToken();
        }

        @JavascriptInterface
        public void SetNotificationPosition(int position) {
            appPreferences.put(Constants.PREF_NOTIFICATION_POSITION, position);
        }

        @JavascriptInterface
        public void SetNotificationRepeat(int times) {
            appPreferences.put(Constants.PREF_NOTIFICATION_REPEAT, times);
        }

        @JavascriptInterface
        public void SetNotificationSinceTime(long time) {
            appPreferences.put(Constants.PREF_NOTIFICATION_SINCE_TIME, time);
        }

        @JavascriptInterface
        public void RunNotificationService() {
            InitNotifications(0, mWebViewContext);
        }

        @JavascriptInterface
        public void StopNotificationService() {
            StopNotifications();
        }

        @JavascriptInterface
        public boolean hasNotificationPermission() {
            return Tools.hasNotificationPermission(mWebViewContext);
        }

        @JavascriptInterface
        public void upNotificationState(boolean Notify) {
            appPreferences.put(Constants.PREF_NOTIFICATION_BACKGROUND, Notify);
        }

        @JavascriptInterface
        public void SetNotificationLive(boolean Notify) {
            appPreferences.put(Constants.PREF_NOTIFICATION_STREAM_LIVE, Notify);
        }

        @JavascriptInterface
        public void SetNotificationTitle(boolean Notify) {
            appPreferences.put(Constants.PREF_NOTIFICATION_STREAM_TITLE, Notify);
        }

        @JavascriptInterface
        public void SetNotificationGame(boolean Notify) {
            appPreferences.put(Constants.PREF_NOTIFICATION_STREAM_GAME, Notify);
        }

        @JavascriptInterface
        public void setAppIds(String client_id, String client_secret, String redirect_uri) {
            appPreferences.put(Constants.PREF_CLIENT_ID, client_id);
            appPreferences.put(Constants.PREF_CLIENT_SECRET, client_secret);
            appPreferences.put(Constants.PREF_REDIRECT_URI, redirect_uri);
        }

        @JavascriptInterface
        public String getAppToken() {
            return Tools.getString(Constants.PREF_CLIENT_TOKEN, null, appPreferences);
        }

        @JavascriptInterface
        public void setAppToken(String token) {
            appPreferences.put(Constants.PREF_CLIENT_TOKEN, token);
        }

        @JavascriptInterface
        public void UpdateBlockedChannels(String channelsJson) {
            String savedChannels = Tools.getString(Constants.BLOCKED_CHANNEL, null, appPreferences);

            if (!Objects.equals(savedChannels, channelsJson)) {
                appPreferences.put(Constants.BLOCKED_CHANNEL, channelsJson);
                RefreshChannel(Constants.CHANNEL_TYPE_LIVE, true, mWebViewContext);
            }
        }

        @JavascriptInterface
        public void UpdateBlockedGames(String gamesJson) {
            String savedGames = Tools.getString(Constants.BLOCKED_GAMES, null, appPreferences);

            if (!Objects.equals(savedGames, gamesJson)) {
                appPreferences.put(Constants.BLOCKED_GAMES, gamesJson);
                RefreshChannel(Constants.CHANNEL_TYPE_GAMES, true, mWebViewContext);
            }
        }

        @JavascriptInterface
        public void UpdateUserId(String id, String name, String access_token) {
            appPreferences.put(Constants.PREF_USER_ID, id);

            if (id != null) {
                appPreferences.put(id + Constants.PREF_ACCESS_TOKEN, access_token);

                //The full channel sync does network and TV provider writes for seconds,
                //posting it keeps the shared JS bridge thread free instead of blocking
                //every other bridge call behind it
                ChannelHandler.post(() -> {
                    try {
                        ChannelsUtils.UpdateAllChannels(mWebViewContext, appPreferences, Constants.CHANNELS_NAMES);
                    } catch (Exception e) {
                        Tools.recordException(TAG, "UpdateUserId channels Exception ", e);
                    }
                });
            }

            if (id == null) {
                StopNotifications();

                mUpdateUserChannels();
            }

            if (access_token == null) {
                Tools.eraseTokens(id, appPreferences);
            }
        }

        void mUpdateUserChannels() {
            if (!canRunChannel) return;

            ChannelHandler.post(() -> {
                try {
                    ChannelsUtils.UpdateUserChannels(mWebViewContext, appPreferences, Constants.CHANNELS_NAMES);
                } catch (Exception e) {
                    Tools.recordException(TAG, "mUpdateUserChannels Exception ", e);
                }
            });
        }

        @JavascriptInterface
        public void upDateLang(String lang) {
            appPreferences.put(Constants.PREF_USER_LANGUAGE, lang);
        }

        @JavascriptInterface
        public void Settings_SetPingWarning(boolean warning) {
            PingWarning = warning;
        }

        @JavascriptInterface
        public void SetFullScreenSize(int mFullScreenSize) {
            FullScreenSize = mFullScreenSize;
        }

        @JavascriptInterface
        public void SetFullScreenPosition(int mFullScreenPosition) {
            FullScreenPosition = mFullScreenPosition;
        }

        @JavascriptInterface
        public void mupdatesize(boolean FullScreen) {
            runOnUiThread(() -> updateVideSize(FullScreen));
        }

        @JavascriptInterface
        public void mupdatesizePP(boolean FullScreen) {
            runOnUiThread(() -> updateVideSizePP(FullScreen));
        }

        @JavascriptInterface
        public void getDuration(String callback) {
            runOnUiThread(() -> {
                if (PlayerObj[0].player != null) {
                    evaluateJs(mWebView, "smartTwitchTV." + callback + "(" + PlayerObj[0].player.getDuration() + ")");
                }
            });
        }

        @JavascriptInterface
        public void updateScreenDuration(String callback, long key, String obj_id) {
            runOnUiThread(() -> {
                if (PlayerObj[0].player != null) {
                    evaluateJs(
                        mWebView,
                        "smartTwitchTV." + callback + "('" + obj_id + "'," + key + "," + PlayerObj[0].player.getDuration() + ")"
                    );
                }
            });
        }

        @JavascriptInterface
        public void mseekTo(long position) {
            mseekToInternal(position, false);
        }

        @JavascriptInterface
        public void mseekToScrub(long position) {
            mseekToInternal(position, true);
        }

        private void mseekToInternal(long position, boolean closestSync) {
            runOnUiThread(() -> {
                if (PlayerObj[0].player != null) {
                    long duration = PlayerObj[0].player.getDuration();
                    long jumpPosition = position > 0 ? position : 0;

                    if (duration > 0 && jumpPosition >= duration) jumpPosition = Math.max(0L, duration - 1000);

                    PlayerCurrentPosition = jumpPosition;
                    PlayerObj[0].player.setSeekParameters(
                        closestSync && PlayerObj[0].Type == 2 ? SeekParameters.CLOSEST_SYNC : SeekParameters.DEFAULT
                    );
                    //Make sure we are playing and not paused, this way the listeners will properly work
                    PlayerObj[0].player.setPlayWhenReady(true);
                    PlayerObj[0].player.seekTo(jumpPosition);
                }
            });
        }

        @JavascriptInterface
        public void SetReUsePlayer(boolean mReUsePlayer) {
            reUsePlayer = mReUsePlayer;
        }

        @JavascriptInterface
        public void CheckReUsePlayer(String CodecListToCheck) {
            if (CodecListToCheck == null || CodecListToCheck.isEmpty()) reUsePlayer = true;
            else reUsePlayer = Tools.DefectedCodecDontExist(CodecListToCheck.split(","));
        }

        @JavascriptInterface
        public void ReuseFeedPlayerPrepare(int trackSelectorPos) {
            runOnUiThread(() -> {
                PlayerObj[4].playerView.setLayoutParams(HideLayout);

                if (PlayerObj[4].player != null) PlayerObj[4].player.setPlayWhenReady(false);

                PlayerObjUpdateTrackSelector(4, trackSelectorPos);
            });
        }

        @JavascriptInterface
        public void ReuseFeedPlayer(String uri, String mainPlaylistString, int Type, long ResumePosition, int PlayerObjPosition) {
            runOnUiThread(() -> {
                //Make sure callbacks are removed before
                if (PlayerObj[4].player != null) {
                    PlayerObj[4].CheckHandler.removeCallbacksAndMessages(null);
                    PlayerObj[4].player.setPlayWhenReady(false);
                    PlayerObj[4].playerView.setLayoutParams(HideLayout);
                }

                //Make sure the listener is removed also from the player that will be released
                if (PlayerObj[PlayerObjPosition].player != null) {
                    PlayerObj[PlayerObjPosition].CheckHandler.removeCallbacksAndMessages(null);
                    PlayerObj[PlayerObjPosition].player.setPlayWhenReady(false);
                }

                if (!MultiStreamEnable && PlayerObjPosition == 1) {
                    PicturePicture = true;
                    //Call this always before starting the players
                    ResetPPView();
                }

                // Minor delay to make sure there is no visual glitches
                // that can happen when using setPlayer on active players
                // this also may help to prevent slowend devices lag
                // as all players are on a paused state before doing the changes
                MainThreadHandler.postDelayed(
                    () -> {
                        boolean mReUsePlayer = CanReUsePlayer(mainPlaylistString, MultiStreamEnable ? 1 : PlayerObjPosition);

                        Set_PlayerObj(
                            false,
                            Type,
                            ResumePosition,
                            MultiStreamEnable ? 1 : PlayerObjPosition, // always 0 or 1... so safe to use position
                            PlayerObjPosition
                        );

                        if (mReUsePlayer) {
                            PlayerObjUpdateTrackSelector(4, PlayerObj[PlayerObjPosition].trackSelectorParametersPosition);

                            ReUsePlayer(PlayerObjPosition);
                        } else {
                            if (PlayerObj[4].player != null) Clear_PreviewPlayer();

                            PlayerObj[PlayerObjPosition].mediaSources = Tools.buildMediaSource(
                                Uri.parse(uri),
                                mWebViewContext,
                                Type,
                                getLowLatency(Type, PlayerObjPosition),
                                speedAdjustment,
                                mainPlaylistString,
                                userAgent
                            );

                            SetupPlayer(PlayerObjPosition);
                        }

                        PreviewPlayerPlaylist = null;
                    },
                    50
                );
            });
        }

        @JavascriptInterface
        public void StartAuto(String uri, String mainPlaylistString, int Type, long ResumePosition, int position) {
            runOnUiThread(() -> {
                boolean startPlayer = PlayerObj[0].player == null || !PlayerObj[0].isScreenPreview;

                if (startPlayer) {
                    if (position == 1) {
                        PicturePicture = true;
                        //Call this always before starting the player
                        ResetPPView();
                    }

                    if (position == 0) hidePreviewLoading();
                    VideoWebHolder.bringChildToFront(mWebView);

                    Set_PlayerObj(
                        false,
                        Type,
                        ResumePosition,
                        position, // always 0 or 1... so safe to use position
                        position
                    );

                    PlayerObj[position].mediaSources = Tools.buildMediaSource(
                        Uri.parse(uri),
                        mWebViewContext,
                        Type,
                        getLowLatency(Type, position),
                        speedAdjustment,
                        mainPlaylistString,
                        userAgent
                    );

                    SetupPlayer(position);

                    PreviewPlayerPlaylist = null;
                } else {
                    mFixViewPosition(position, Type);
                }
            });
        }

        @JavascriptInterface
        public void FixViewPosition(int position, int Type) {
            runOnUiThread(() -> mFixViewPosition(position, Type));
        }

        void mFixViewPosition(int position, int Type) {
            hideLoading(5);
            if (position == 0) hidePreviewLoading();
            PlayerObj[position].isScreenPreview = false;
            PlayerObj[position].Type = Type;
            resetPreviewFade(PlayerObj[position].playerView);
            PlayerObj[0].playerView.setLayoutParams(PlayerViewDefaultSize);
            VideoWebHolder.bringChildToFront(mWebView);

            if (PlayerObj[0].player != null) evaluateJs(
                mWebView,
                "smartTwitchTV.Play_UpdateDuration(" + PlayerObj[0].player.getDuration() + ")"
            );
        }

        @JavascriptInterface
        public void RestartPlayer(int Type, long ResumePosition, int position) {
            runOnUiThread(() -> {
                //Player Restart options... the player may randomly display a flicker green screen, or odd green artifacts after a player start or SwitchPlayer
                //The odd behavior will stay until the player is releasePlayer
                SimpleReleasePlayer(position);
                SetupPlayer(position);
            });
        }

        //        @JavascriptInterface
        //        public void PlayerEventListenerClearTest() {
        //
        //            runOnUiThread(() -> PlayerEventListenerClear(1, 0));
        //
        //        }

        @JavascriptInterface
        public String mMethodUrlHeaders(String urlString, int timeout, String postMessage, String Method, long checkResult, String JsonHeadersArray) {
            try {
                Tools.ResponseObj response = Tools.MethodUrlHeaders(urlString, timeout, postMessage, Method, 0L, JsonHeadersArray);

                if (response != null) return new Gson().toJson(response);
            } catch (Exception e) { //Most are RejectedExecutionException
                Tools.recordException(TAG, "mMethodUrlHeaders Exception ", e);
            }

            return Tools.ResponseObjToString(checkResult);
        }

        // Used only by this APK's generated callback scripts, including before the web bundle exists.
        @JavascriptInterface
        public boolean IsRequestPageCurrent(long page) {
            return requests.isCurrentPage(page);
        }

        @JavascriptInterface
        public String BasexmlHttpGetResult(int DataResultPos) {
            return requests.consume(DataResultPos);
        }

        // All JS consumers read a result once, synchronously as the callback argument.
        // Rejections use an inline JSON string, so a full result store needs no extra slot.
        private String bridgeResult(int slot, String value) {
            if (slot < 0) return new Gson().toJson(value);
            if (requests.publish(slot, value)) return "Android.BasexmlHttpGetResult(" + slot + ")";
            return null;
        }

        private String jsString(String value) {
            return new Gson().toJson(String.valueOf(value));
        }

        @JavascriptInterface
        public void XmlHttpGetFull(
            String urlString, int timeout, String postMessage, String Method, String JsonHeadersArray,
            String callback, long checkResult, String check_1, String check_2, String check_3,
            String check_4, String check_5, String callBackSuccess, String callBackError
        ) {
            if (requests.isClosed()) return;
            final long page = requests.pageGeneration();
            final int slot = requests.reserve(page);
            if (slot < 0) {
                deliverFull(page, -1, Tools.ResponseObjToString(checkResult), callback, checkResult,
                    check_1, check_2, check_3, check_4, check_5, callBackSuccess, callBackError);
                return;
            }
            try {
                requests.execute(() -> {
                    if (!requests.isCurrentPage(page)) return;
                    String value;
                    try {
                        Tools.ResponseObj response = Tools.MethodUrlHeaders(urlString, timeout, postMessage, Method, checkResult, JsonHeadersArray);
                        value = response == null ? Tools.ResponseObjToString(checkResult) : new Gson().toJson(response);
                    } catch (Exception e) {
                        value = Tools.ResponseObjToString(checkResult);
                    }
                    deliverFull(page, slot, value, callback, checkResult, check_1, check_2, check_3, check_4, check_5, callBackSuccess, callBackError);
                });
            } catch (java.util.concurrent.RejectedExecutionException e) {
                requests.release(slot);
                // Do not publish into the released slot: another bridge thread may reserve it.
                deliverFull(page, -1, Tools.ResponseObjToString(checkResult), callback, checkResult,
                    check_1, check_2, check_3, check_4, check_5, callBackSuccess, callBackError);
            }
        }

        private void deliverFull(long page, int slot, String value, String callback, long checkResult,
            String check_1, String check_2, String check_3, String check_4, String check_5, String success, String error) {
            requests.postPage(page, PlayerActivity.this::runOnUiThread, () -> {
                String result = bridgeResult(slot, value);
                if (result == null || mWebView == null) return;
                evaluateJs(mWebView, RequestDispatcher.callbackScript(page, result, callback, checkResult + "," +
                    jsString(check_1) + "," + jsString(check_2) + "," + jsString(check_3) + "," + jsString(check_4) + "," +
                    jsString(check_5) + "," + jsString(success) + "," + jsString(error)));
            });
        }

        @JavascriptInterface
        public void BasexmlHttpGet(
            String urlString, int timeout, String postMessage, String Method, String JsonHeadersArray,
            String callback, long checkResult, long key, String callbackSuccess, String calbackError
        ) {
            if (requests.isClosed()) return;
            final long page = requests.pageGeneration();
            final int slot = requests.reserve(page);
            if (slot < 0) {
                deliverBase(page, -1, Tools.ResponseObjToString(checkResult), callback, checkResult, key, callbackSuccess, calbackError);
                return;
            }
            try {
                requests.execute(() -> {
                    if (!requests.isCurrentPage(page)) return;
                    String value;
                    try {
                        Tools.ResponseObj response = Tools.MethodUrlHeaders(urlString, timeout, postMessage, Method, checkResult, JsonHeadersArray);
                        value = response == null ? Tools.ResponseObjToString(checkResult) : new Gson().toJson(response);
                    } catch (Exception e) {
                        value = Tools.ResponseObjToString(checkResult);
                    }
                    deliverBase(page, slot, value, callback, checkResult, key, callbackSuccess, calbackError);
                });
            } catch (java.util.concurrent.RejectedExecutionException e) {
                requests.release(slot);
                deliverBase(page, -1, Tools.ResponseObjToString(checkResult), callback, checkResult, key, callbackSuccess, calbackError);
            }
        }

        private void deliverBase(long page, int slot, String value, String callback, long checkResult, long key, String success, String error) {
            requests.postPage(page, PlayerActivity.this::runOnUiThread, () -> {
                String result = bridgeResult(slot, value);
                if (result == null || mWebView == null) return;
                evaluateJs(mWebView, RequestDispatcher.callbackScript(page, result, callback, key + "," +
                    jsString(success) + "," + jsString(error) + "," + checkResult));
            });
        }

        @JavascriptInterface
        public void SetFeedPosition(int position) {
            runOnUiThread(() -> PlayerObj[4].playerView.setLayoutParams(PlayerViewExtraLayout[PreviewSize][position]));
        }

        //        @JavascriptInterface
        //        public void TestFun() {
        //            runOnUiThread(() -> {
        //
        //                FrameLayout.LayoutParams temp = new FrameLayout.LayoutParams(0, 0, 0);
        //                PlayerObj[0].playerView.setLayoutParams(temp);
        //                PlayerObj[0].playerView.setLayoutParams(PlayerViewDefaultSize);
        //
        //            });
        //        }

        @JavascriptInterface
        public void ClearFeedPlayer() {
            runOnUiThread(() -> {
                if (PlayerObj[4].player != null) Clear_PreviewPlayer();
            });
        }

        @JavascriptInterface
        public void StartFeedPlayer(String uri, String mainPlaylistString, int position, long resumePosition, boolean isVod) {
            runOnUiThread(() -> {
                //Reset the Z position of the PP player so it show above the other on android 7 and older
                //Call this always before starting the player
                if (IsUsingSurfaceView) {
                    SurfaceView PlayerSurfaceView = (SurfaceView) PlayerObj[4].playerView.getVideoSurfaceView();

                    if (PlayerSurfaceView != null) {
                        PlayerSurfaceView.setZOrderMediaOverlay(true);
                    }
                }

                PreviewPlayerPlaylist = mainPlaylistString;
                int Type = isVod ? 2 : 1;
                PlayerObj[4].mediaSources = Tools.buildMediaSource(
                    Uri.parse(uri),
                    mWebViewContext,
                    Type,
                    getLowLatency(Type),
                    speedAdjustment,
                    mainPlaylistString,
                    userAgent
                );

                Set_PlayerObj(
                    false,
                    isVod ? 2 : 1,
                    resumePosition,
                    AllMainPlayerInUse() ? 2 : 1, //Technically the trackSelectorParameters[2] is requires less performance, when all player are be used use 2
                    4
                );

                PlayerObj[4].playerView.setLayoutParams(PlayerViewExtraLayout[PreviewSize][position]);

                SetupPlayer(4);
            });
        }

        @JavascriptInterface
        public void SetPlayerViewFeedBottom(float bottom, int web_height) {
            int i, j, len = PlayerViewExtraLayout.length, lenEx;

            float scale = (float) ScreenSize.y / web_height; //WebView screen size is not the same size as device screen
            int bottomMargin = (int) Math.floor(ScreenSize.y - (bottom * scale));

            for (i = 0; i < len; i++) {
                lenEx = PlayerViewExtraLayout[i].length;
                for (j = 0; j < lenEx; j++) {
                    PlayerViewExtraLayout[i][j].bottomMargin = bottomMargin;
                }
            }
        }

        @JavascriptInterface
        public void SetPlayerViewSidePanel(float bottom, float right, float left, int web_height) {
            PlayerViewSidePanel = Tools.BasePreviewLayout(bottom, right, left, web_height, ScreenSize, false);
        }

        @JavascriptInterface
        public void StartSidePanelPlayer(String uri, String mainPlaylistString) {
            runOnUiThread(() -> {
                PlayerObj[0].mediaSources = Tools.buildMediaSource(
                    Uri.parse(uri),
                    mWebViewContext,
                    1,
                    getLowLatency(1, 0),
                    speedAdjustment,
                    mainPlaylistString,
                    userAgent
                );

                PlayerObj[0].playerView.setLayoutParams(PlayerViewSidePanel);
                VideoWebHolder.bringChildToFront(mWebView);

                Set_PlayerObj(true, 1, 0, 0, 0);
                showPreviewLoading(PlayerViewSidePanel);

                SetupPlayer(0);
            });
        }

        @JavascriptInterface
        public void StartScreensPlayer(
            String uri,
            String mainPlaylistString,
            int ResumePosition,
            float bottom,
            float right,
            float left,
            int web_height,
            int Type,
            boolean bigger
        ) {
            runOnUiThread(() -> {
                PlayerObj[0].mediaSources = Tools.buildMediaSource(
                    Uri.parse(uri),
                    mWebViewContext,
                    Type,
                    getLowLatency(Type, 0),
                    speedAdjustment,
                    mainPlaylistString,
                    userAgent
                );

                PlayerViewScreensLayout = Tools.BasePreviewLayout(bottom, right, left, web_height, ScreenSize, bigger);

                PlayerObj[0].playerView.setLayoutParams(PlayerViewScreensLayout);
                VideoWebHolder.bringChildToFront(mWebView);

                Set_PlayerObj(true, Type, ResumePosition, 0, 0);
                showPreviewLoading(PlayerViewScreensLayout);

                SetupPlayer(0);
            });
        }

        @JavascriptInterface
        public void SidePanelPlayerRestore() {
            runOnUiThread(() -> {
                PlayerObj[0].isScreenPreview = true;
                PlayerObj[0].playerView.setLayoutParams(PlayerViewSidePanel);
                if (PlayerObj[0].previewFrameRendered) {
                    hidePreviewLoading();
                    VideoWebHolder.bringChildToFront(VideoHolder);
                } else if (PlayerObj[0].player != null) {
                    showPreviewLoading(PlayerViewSidePanel);
                }
            });
        }

        @JavascriptInterface
        public void ScreenPlayerRestore(float bottom, float right, float left, int web_height, int Type, boolean bigger) {
            runOnUiThread(() -> {
                if (PlayerObj[0].player != null) {
                    PlayerObj[0].isScreenPreview = true;
                    PlayerViewScreensLayout = Tools.BasePreviewLayout(bottom, right, left, web_height, ScreenSize, bigger);
                    PlayerObj[0].playerView.setLayoutParams(PlayerViewScreensLayout);
                    if (PlayerObj[0].previewFrameRendered) {
                        hidePreviewLoading();
                        VideoWebHolder.bringChildToFront(VideoHolder);
                    } else {
                        showPreviewLoading(PlayerViewScreensLayout);
                    }
                }
            });
        }

        @JavascriptInterface
        public void ClearSidePanelPlayer() {
            runOnUiThread(() -> {
                VideoWebHolder.bringChildToFront(mWebView);
                ClearPlayer(0);
                PlayerCurrentPosition = 0L;
            });
        }

        @JavascriptInterface
        public void mSetlatency(int LowLatency) {
            mLowLatency = LowLatency;
        }

        @JavascriptInterface
        public void mSetlatencyVod(int LowLatencyVod) {
            mLowLatencyVod = LowLatencyVod;
        }

        @JavascriptInterface
        public void setSpeedAdjustment(boolean pSpeedAdjustment) {
            speedAdjustment = pSpeedAdjustment;
        }

        @JavascriptInterface
        public void stopVideo() {
            runOnUiThread(PlayerActivity.this::ResetPlayerState);
        }

        @JavascriptInterface
        public void mClearSmallPlayer() {
            runOnUiThread(() -> {
                PicturePicture = false;
                ClearPlayer(1);
            });
        }

        @JavascriptInterface
        public void mSwitchPlayer() {
            runOnUiThread(PlayerActivity.this::SwitchPlayer);
        }

        @JavascriptInterface
        public void mSwitchPlayerPosition(int mPicturePicturePosition) {
            PicturePicturePosition = mPicturePicturePosition;
            runOnUiThread(() -> UpdateSizePosSmall(1, true));
        }

        @JavascriptInterface
        public void mSetPlayerPosition(int PicturePicturePos) {
            PicturePicturePosition = PicturePicturePos;
        }

        @JavascriptInterface
        public void mSwitchPlayerSize(int mPicturePictureSize) {
            PicturePictureSize = mPicturePictureSize;
            runOnUiThread(() -> UpdateSizePosSmall(1, false));
        }

        @JavascriptInterface
        public void mSetPlayerSize(int mPicturePictureSize) {
            PicturePictureSize = mPicturePictureSize;
            runOnUiThread(PlayerActivity.this::SetDefaultLayouts);
        }

        @JavascriptInterface
        public void SetAudioEnabled(boolean pos1, boolean pos2, boolean pos3, boolean pos4) {
            AudioEnabled[0] = pos1;
            AudioEnabled[1] = pos2;
            AudioEnabled[2] = pos3;
            AudioEnabled[3] = pos4;
        }

        @JavascriptInterface
        public void SetVolumes(float pos1, float pos2, float pos3, float pos4) {
            PlayerObj[0].volume = pos1;
            PlayerObj[1].volume = pos2;
            PlayerObj[2].volume = pos3;
            PlayerObj[3].volume = pos4;
        }

        @JavascriptInterface
        public void ApplyAudio() {
            runOnUiThread(PlayerActivity.this::ApplyAudioAll);
        }

        @JavascriptInterface
        public void SetPreviewOthersAudio(int volume) {
            AudioMaxPreviewVisible = volume / 100f;
        }

        @JavascriptInterface
        public void SetPreviewAudio(int volume) {
            PlayerObj[4].volume = volume / 100f;
        }

        @JavascriptInterface
        public void SetPreviewSize(int mPreviewSize) {
            PreviewSize = mPreviewSize;
        }

        @JavascriptInterface
        public void SetMainPlayerBitrate(int Bitrate, int Resolution) {
            PlayerBitrate[0] = Bitrate == 0 ? Integer.MAX_VALUE : Bitrate;
            PlayerResolution[0] = Resolution == 0 ? Integer.MAX_VALUE : (Resolution + 10);
            int width = Resolution == 0 ? Integer.MAX_VALUE : (int) ((PlayerResolution[0] * 16.0f) / 9.0f);

            PlayerObjUpdateTrackSelectorParameters(0, mWebViewContext, width);
        }

        @JavascriptInterface
        public void SetSmallPlayerBitrate(int Bitrate, int Resolution) {
            PlayerBitrate[1] = Bitrate == 0 ? Integer.MAX_VALUE : Bitrate;
            PlayerResolution[1] = Resolution == 0 ? Integer.MAX_VALUE : (Resolution + 10);
            int width = Resolution == 0 ? Integer.MAX_VALUE : (int) ((PlayerResolution[1] * 16.0f) / 9.0f);

            // Prevent small window causing lag to the device
            // Bitrates bigger then 8Mbs on two simultaneous video playback side by side can slowdown some devices
            // even though that device can play a 2160p60 at 30+Mbs on a single playback without problem
            PlayerObjUpdateTrackSelectorParameters(1, mWebViewContext, width);

            //When all player are in use this will be used Max 720p60 res
            PlayerBitrate[2] = Math.min(PlayerBitrate[1], 4000000);
            PlayerResolution[2] = Math.min(PlayerResolution[1], 730);

            PlayerObjUpdateTrackSelectorParameters(2, mWebViewContext, width);
        }

        @JavascriptInterface
        public long getsavedtime() {
            return PlayerObj[0].ResumePosition;
        }

        @JavascriptInterface
        public long gettime() {
            return PlayerCurrentPosition > 0 ? PlayerCurrentPosition : 0;
        }

        @JavascriptInterface
        public long getWallClockOffset() {
            return PlayerWallClockOffset;
        }

        @JavascriptInterface
        public long gettimepreview() {
            return SmallPlayerCurrentPosition > 0 ? SmallPlayerCurrentPosition : 0;
        }

        @JavascriptInterface
        public void SetCurrentPositionTimeout(int mCurrentPosition) {
            CurrentPositionTimeout = Math.max(mCurrentPosition, 100);
        }

        @JavascriptInterface
        public String getManufacturer() {
            return Build.MANUFACTURER;
        }

        @JavascriptInterface
        public String getDevice() {
            return Build.MODEL;
        }

        @JavascriptInterface
        public int getSDK() {
            return Build.VERSION.SDK_INT;
        }

        @JavascriptInterface
        public void mKeepScreenOn(boolean keepOn) {
            runOnUiThread(() -> KeepScreenOn(keepOn));
        }

        @JavascriptInterface
        public void PlayPauseChange() {
            runOnUiThread(() -> {
                if (PlayerObj[0].player != null) {
                    boolean state = !PlayerObj[0].player.isPlaying();

                    for (int i = 0; i < PlayerAccount; i++) {
                        //A player held by an ad break stays paused, the hold check restarts it once the break is over
                        if (PlayerObj[i].player != null && !(state && PlayerObj[i].adHold)) PlayerObj[i].player.setPlayWhenReady(state);
                    }

                    KeepScreenOn(state);
                    evaluateJs(mWebView, "smartTwitchTV.Play_PlayPauseChange(" + state + "," + PlayerObj[0].Type + ")");
                }
            });
        }

        @JavascriptInterface
        public void PlayPause(boolean state) {
            runOnUiThread(() -> {
                for (int i = 0; i < PlayerAccount; i++) {
                    //Same as above, an ad held player is not resumed by hand
                    if (PlayerObj[i].player != null && !(state && PlayerObj[i].adHold)) PlayerObj[i].player.setPlayWhenReady(state);
                }

                KeepScreenOn(state);
            });
        }

        @JavascriptInterface
        public boolean getPlaybackState() {
            return PlayerObj[0].IsPlaying;
        }

        @JavascriptInterface
        public void setPlaybackSpeed(float speed) {
            runOnUiThread(() -> {
                for (int i = 0; i < PlayerAccount; i++) {
                    PlayerObj[i].playbackSpeed = speed;

                    //The speed asked for wins over the ad shield's
                    PlayerObj[i].adShieldSlowed = false;

                    if (PlayerObj[i].player != null) PlayerObj[i].player.setPlaybackParameters(new PlaybackParameters(speed));
                }
            });
        }

        @JavascriptInterface
        public void SetBuffer(int Type, int buffer_size) {
            BUFFER_SIZE[Type - 1] = Math.min(buffer_size, 15000);
        }

        @JavascriptInterface
        public String getversion() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public boolean getdebug() {
            return BuildConfig.DEBUG;
        }

        @JavascriptInterface
        public void clearCookie() {
            CookieManager.getInstance().removeAllCookies(null);
            CookieManager.getInstance().flush();
        }

        @JavascriptInterface
        public String getVideoQualityString() {
            return VideoQualityResult;
        }

        @JavascriptInterface
        public void getVideoQuality(int Type) {
            VideoQualityResult = null;

            runOnUiThread(() -> {
                if (PlayerObj[0].player != null) VideoQualityResult = Tools.GetVideoQuality(PlayerObj[0].player.getVideoFormat());

                evaluateJs(mWebView, "smartTwitchTV.Play_ShowVideoQuality(" + Type + ",Android.getVideoQualityString())");
            });
        }

        @JavascriptInterface
        public String getVideoStatusString() {
            return getVideoStatusResult;
        }

        @JavascriptInterface
        public void getVideoStatus(boolean showLatency, int Type) {
            getVideoStatusResult = null;

            runOnUiThread(() -> {
                long buffer = 0L;
                long LiveOffset = 0L;
                long Duration = 0L;
                long Position = 0L;

                if (PlayerObj[0].player != null) {
                    buffer = PlayerObj[0].player.getTotalBufferedDuration();
                    Duration = PlayerObj[0].player.getDuration();
                    Position = PlayerObj[0].player.getCurrentPosition();

                    LiveOffset = getCurrentLiveOffset(0, Duration, Position);
                }

                getVideoStatusResult = new Gson()
                    .toJson(
                        new Object[] {
                            Tools.GetCounters(conSpeed, conSpeedAVG, SpeedCounter), //0
                            Tools.GetCounters(netActivity, NetActivityAVG, NetCounter), //1
                            droppedFrames, //2
                            DroppedFramesTotal, //3
                            Tools.getTime(buffer), //4
                            Tools.getTime(LiveOffset), //5
                            Tools.GetCounters(PingValue, PingValueAVG, PingCounter), //6
                            (buffer / 1000.0), //7
                            Duration, //8
                            Position //9
                        }
                    );
                //Erase after read
                netActivity = 0L;

                evaluateJs(mWebView, "smartTwitchTV.Play_ShowVideoStatus(" + showLatency + "," + Type + ",Android.getVideoStatusString())");
            });
        }

        @JavascriptInterface
        public void getLatency(int chat_number) {
            runOnUiThread(() -> {
                if (PlayerObj[chat_number].player != null) {
                    //Reset the offset to force a recalculation on it update
                    PlayerObj[chat_number].LatencyOffSet = 0;

                    long LiveOffset = getCurrentLiveOffset(
                        chat_number,
                        PlayerObj[chat_number].player.getDuration(),
                        PlayerObj[chat_number].player.getCurrentPosition()
                    );

                    evaluateJs(mWebView, "smartTwitchTV.ChatLive_SetLatency(" + chat_number + "," + LiveOffset + ")");
                }
            });
        }

        @JavascriptInterface
        public boolean deviceIsTV() {
            return deviceIsTV;
        }

        @JavascriptInterface
        public void keyEvent(int key, int keyaction) {
            runOnUiThread(() -> mWebView.dispatchKeyEvent(new KeyEvent(keysAction[keyaction], keys[key])));
        }

        @JavascriptInterface
        public String getcodecCapabilities(String CodecType) {
            return Tools.codecCapabilities(CodecType);
        }

        @JavascriptInterface
        public void setBlackListMediaCodec(String CodecList) {
            String[] Codecs = CodecList != null && !CodecList.isEmpty() ? CodecList.toLowerCase(Locale.US).split(",") : null;

            BLACKLISTED_CODECS = Codecs != null ? new BlackListMediaCodecSelector(Codecs, false) : null;
            BLACKLISTED_CODECS_FALLBACK = Codecs != null ? new BlackListMediaCodecSelector(Codecs, true) : null;
        }

        @JavascriptInterface
        public void msetPlayer(boolean surface_view, boolean FullScreen) {
            runOnUiThread(() -> {
                setPlayerSurface(surface_view);

                if (FullScreen) updateVideSizePP(true);
                else updateVideSize(false);

                UpdateSizePosSmall(1, false);
            });
        }

        @JavascriptInterface
        public void mhideSystemUI() {
            runOnUiThread(PlayerActivity.this::hideSystemUI);
        }

        @JavascriptInterface
        public void EnableMultiStream(boolean MainBig, int offset) {
            runOnUiThread(() -> {
                MultiStreamEnable = true;
                if (MainBig) SetMultiStreamMainBig(offset);
                else SetMultiStream();
            });
        }

        @JavascriptInterface
        public void DisableMultiStream() {
            runOnUiThread(() -> {
                MultiStreamEnable = false;
                UnSetMultiStream();
            });
        }

        @JavascriptInterface
        public void StartMultiStream(int position, String uri, String mainPlaylistString, boolean Restart) {
            runOnUiThread(() -> {
                //Player Restart options... the player may randomly display a flicker green screen, or odd green artifacts after a SetMultiStreamMainBig
                //The odd behavior will stay until the player is releasePlayer
                if (Restart) SimpleReleasePlayer(position);

                Set_PlayerObj(false, 1, 0, 1, position);

                PlayerObj[position].mediaSources = Tools.buildMediaSource(
                    Uri.parse(uri),
                    mWebViewContext,
                    1,
                    getLowLatency(1, position),
                    speedAdjustment,
                    mainPlaylistString,
                    userAgent
                );

                SetupPlayer(position);

                if (PlayerObj[4].player != null) Clear_PreviewPlayer();
                PreviewPlayerPlaylist = null;
            });
        }

        @JavascriptInterface
        public boolean isAccessibilitySettingsOn() {
            try {
                return Settings.Secure.getInt(mWebViewContext.getContentResolver(), android.provider.Settings.Secure.ACCESSIBILITY_ENABLED) == 1;
            } catch (Settings.SettingNotFoundException ignore) {}

            return false;
        }

        @JavascriptInterface
        public String getWebviewVersion() {
            return Tools.getWebviewVersion(mWebViewContext);
        }

        @JavascriptInterface
        public String getQualities() {
            return Tools.getQualities(PlayerObj[0].trackSelector);
        }

        @JavascriptInterface
        public void SetQuality(int position) {
            mSetQuality(position);
        }

        @JavascriptInterface
        public void setBlackListQualities(String qualitiesList) {
            BLACKLISTED_QUALITIES = qualitiesList != null && !qualitiesList.isEmpty() ? qualitiesList.split(",") : null;
        }

        @JavascriptInterface
        public void LongLog(String log) {
            Tools.LongLog(TAG, log);
        }

        @JavascriptInterface
        public boolean getInstallFromPLay() {
            try {
                return Tools.InstallFromPLay(getApplicationContext());
            } catch (Exception ignore) {
                return false;
            }
        }

        private boolean apkUpdateRunning;

        private void finishAPKUpdate(String error) {
            synchronized (this) {
                apkUpdateRunning = false;
            }
            if (requests.isClosed()) return;
            requests.post(PlayerActivity.this::runOnUiThread, () -> {
                if (requests.isClosed()) return;
                hideLoading(5);
                evaluateJs(mWebView, "if(smartTwitchTV.Main_ApkUpdateFinished){smartTwitchTV.Main_ApkUpdateFinished();}");
                if (error != null) Toast.makeText(mWebViewContext, error, Toast.LENGTH_LONG).show();
            });
        }

        @JavascriptInterface
        public synchronized void UpdateAPK(String apkURL, String failAll, String failDownload) {
            if (requests.isClosed() || apkUpdateRunning) return;
            apkUpdateRunning = true;
            requests.post(PlayerActivity.this::runOnUiThread, () -> {
                if (requests.isClosed()) return;
                try {
                    final Context context = getApplicationContext();
                    if (apkURL == null) {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + context.getPackageName())));
                        finishAPKUpdate(null);
                        return;
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                        finishAPKUpdate("Allow Smarter Purple TV to install apps, then select Update again.");
                        Intent permission = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()));
                        try {
                            startActivity(permission);
                        } catch (Exception unsupported) {
                            startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
                        }
                        return;
                    }
                    requests.execute(() -> {
                        try {
                            Log.i(TAG, "APK update: downloading");
                            final String file = Tools.DownloadAPK(apkURL, context);
                            if (requests.isClosed()) return;
                            requests.post(PlayerActivity.this::runOnUiThread, () -> {
                                if (requests.isClosed()) return;
                                if (file == null) {
                                    Log.w(TAG, "APK update: download failed");
                                    finishAPKUpdate(failDownload);
                                } else {
                                    boolean launched = Tools.installPackage(PlayerActivity.this, file);
                                    Log.i(TAG, "APK update: installer launched=" + launched);
                                    finishAPKUpdate(launched ? null : failAll);
                                }
                            });
                        } catch (Exception e) {
                            Tools.recordException(TAG, "UpdateAPK worker ", e);
                            finishAPKUpdate(failAll);
                        }
                    });
                } catch (Exception e) {
                    Tools.recordException(TAG, "UpdateAPK Exception ", e);
                    finishAPKUpdate(failAll);
                }
            });
        }
    }

    // Basic EventListener for exoplayer
    private class PlayerEventListener implements Player.Listener {

        private int position;
        private final int Delay_ms;
        private final int defaultDelayPlayerCheck = 8000;
        private Tracks lastSeenTracks = null;

        private PlayerEventListener(int position) {
            this.position = position;
            this.Delay_ms =
                BUFFER_SIZE[PlayerObj[position].Type - 1] + defaultDelayPlayerCheck + (MultiStreamEnable ? (defaultDelayPlayerCheck / 2) : 0);
        }

        private void UpdatePosition(int position) {
            this.position = position;
        }

        //Why a player is not playing when the stall check finds it, for the debug log
        private void logStall() {
            if (!BuildConfig.DEBUG || PlayerObj[position].player == null) return;

            ExoPlayer player = PlayerObj[position].player;

            Log.i(
                TAG,
                "stall position " +
                position +
                " state " +
                player.getPlaybackState() +
                " suppression " +
                player.getPlaybackSuppressionReason() +
                " loading " +
                player.isLoading() +
                " playWhenReady " +
                player.getPlayWhenReady() +
                " position " +
                player.getCurrentPosition() +
                " buffered " +
                player.getBufferedPosition() +
                " totalBuffered " +
                player.getTotalBufferedDuration() +
                " duration " +
                player.getDuration()
            );
        }

        @Override
        public void onPositionDiscontinuity(@NonNull PositionInfo oldPosition, @NonNull PositionInfo newPosition, int reason) {
            if (BuildConfig.DEBUG) {
                Log.i(TAG, "onPositionDiscontinuity position " + position + " " + oldPosition.positionMs + " -> " + newPosition.positionMs + " reason " + reason);
            }
        }

        @Override
        public void onTracksChanged(@NonNull Tracks tracks) {
            //onTracksChanged -> Called when the available or selected tracks change.
            //When the player is already prepare and one changes the MediaSource this will be called before the new MediaSource is prepare
            //So tracks.getGroups().size() will be 0 and getQualities result = null, after 100ms or so this will be again called and all will be fine
            if (lastSeenTracks != tracks && !tracks.getGroups().isEmpty() && PlayerObj[position].Type < 3) {
                lastSeenTracks = tracks;

                if ((IsInAutoMode || MultiStreamEnable || PicturePicture) && BLACKLISTED_QUALITIES != null && PlayerObj[position].player != null) {
                    setEnabledQualities(position);
                }

                if (position == 0 && !PicturePicture && !MultiStreamEnable) {
                    LoadUrlWebView("javascript:smartTwitchTV.Play_getQualities(" + PlayerObj[position].Type + ")");
                }
            }
        }

        @Override
        public void onMetadata(@NonNull Metadata metadata) {
            //Twitch segments start with an ID3 tag, it is output when playback reaches the segment start
            if (position != 0 || PlayerObj[position].player == null) return;

            long wallClock = 0L;

            for (int i = 0; i < metadata.length(); i++) {
                Metadata.Entry entry = metadata.get(i);

                if (!(entry instanceof TextInformationFrame)) continue;

                TextInformationFrame frame = (TextInformationFrame) entry;

                for (String value : frame.values) {
                    long frameClock = SegmentWallClock.fromFrame(frame.id, value);

                    if (frameClock > 0 && (wallClock == 0L || SegmentWallClock.isPrecise(frame.id))) wallClock = frameClock;
                }
            }

            if (wallClock > 0L) PlayerWallClockOffset = wallClock - PlayerObj[position].player.getCurrentPosition();
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            PlayerObj[position].IsPlaying = isPlaying;
        }

        @Override
        public void onRenderedFirstFrame() {
            if (PlayerObj[position].player == null) return;
            PlayerObj[position].previewFrameRendered = true;
            if (position == 4 || PlayerObj[position].isScreenPreview) {
                if (position == 0 && PlayerObj[position].isScreenPreview) {
                    hidePreviewLoading();
                    VideoWebHolder.bringChildToFront(VideoHolder);
                    LoadUrlWebView("javascript:smartTwitchTV.Play_UpdateDuration(" + PlayerObj[0].player.getDuration() + ")");
                }
                fadePreviewReveal(PlayerObj[position].playerView);
            }
        }

        @Override
        public void onTimelineChanged(Timeline timeline, int reason) {
            if (reason == Player.TIMELINE_CHANGE_REASON_SOURCE_UPDATE && PlayerObj[position].Listener == this) {
                AdShieldStart(position);
            }
        }

        @Override
        public void onPlaybackStateChanged(@Player.State int playbackState) {
            if (PlayerObj[position].player == null) return;

            if (BuildConfig.DEBUG) {
                Log.i(TAG, "onPlaybackStateChanged position " + position + " Type " + PlayerObj[position].Type + " playbackState " + playbackState);
            }

            if (playbackState == Player.STATE_ENDED) {
                PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);
                PlayerObj[position].player.setPlayWhenReady(false);

                PlayerEventListenerClear(position, 0, 0); //player_Ended
            } else if (playbackState == Player.STATE_BUFFERING) {
                //Use the player buffer as a player check state to prevent be buffering for ever
                //If buffer for too long check because the player may have froze
                PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);

                //Ran dry on a live edge an ad break holds: wait paused instead of stalling into resets
                if (!PlayerObj[position].adHold) AdHoldStartIfDry(position);
                PlayerObj[position].CheckHandler.postDelayed(
                        () -> {
                            //Check if Player was released or is on pause
                            if (PlayerObj[position].player == null || !PlayerObj[position].player.isPlaying()) return;

                            logStall();
                            PlayerEventListenerCheckCounter(position, 2, 0); //Player_Lag
                        },
                        Delay_ms
                    );
            } else if (playbackState == Player.STATE_READY) {
                PlayerObj[position].CheckHandler.removeCallbacksAndMessages(null);

                //A new session that starts with ads has nothing live to freeze on: wait paused on the ad's
                //first frame instead of playing it, the hold check restarts at the live edge after it
                if (AdPrerollShouldHold(position)) AdHoldStart(position);

                if (position < 4) {
                    //Main players

                    if (PlayerObj[position].Type == 1) {
                        //If other not playing just play it so they stay in sync
                        if (MultiStreamEnable) {
                            for (int i = 0; i < PlayerAccount; i++) {
                                if (position != i && PlayerObj[i].player != null && !PlayerObj[i].adHold) PlayerObj[i].player.setPlayWhenReady(true);
                            }
                        } else {
                            int OtherPlayer = position ^ 1;
                            if (PlayerObj[OtherPlayer].player != null && !PlayerObj[OtherPlayer].adHold) {
                                if (!PlayerObj[OtherPlayer].player.isPlaying()) PlayerObj[OtherPlayer].player.setPlayWhenReady(true);
                            }
                        }

                        if (position < 2) {
                            //Reset the offset to force a recalculation on it update
                            PlayerObj[position].LatencyOffSet = 0;

                            long LiveOffset = getCurrentLiveOffset(
                                position,
                                PlayerObj[position].player.getDuration(),
                                PlayerObj[position].player.getCurrentPosition()
                            );

                            LoadUrlWebView("javascript:smartTwitchTV.ChatLive_SetLatency(" + position + "," + LiveOffset + ")");
                        }
                    } else if (!PlayerObj[position].isScreenPreview) {
                        LoadUrlWebView("javascript:smartTwitchTV.Play_UpdateDuration(" + PlayerObj[position].player.getDuration() + ")");
                    }
                } else {
                    //Preview player

                    ApplyAudioAll();
                }

                //Delay the counter reset to make sure the connection is fine
                PlayerObj[position].CheckHandler.postDelayed(() -> PlayerObj[position].CheckCounter = 0, defaultDelayPlayerCheck);
            }
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException e) {
            Tools.recordException(TAG, "onPlayerError pos " + position + " e.errorCode " + e.errorCode + " e ", e);

            PlayerEventListenerCheckCounter(position, 1, e.errorCode); //player_Error
        }
    }

    private class AnalyticsEventListener implements AnalyticsListener {

        private final ExoPlayer player;

        AnalyticsEventListener(ExoPlayer player) {
            this.player = player;
        }

        @Override
        public void onVideoDecoderInitialized(
            @NonNull EventTime eventTime,
            @NonNull String decoderName,
            long initializedTimestampMs,
            long initializationDurationMs
        ) {
            VideoDecoderNames.put(player, decoderName);
        }

        @Override
        public final void onDroppedVideoFrames(@NonNull EventTime eventTime, int count, long elapsedMs) {
            droppedFrames += count;
            DroppedFramesTotal += count;
        }

        @Override
        public void onBandwidthEstimate(@NonNull EventTime eventTime, int totalLoadTimeMs, long totalBytesLoaded, long bitrateEstimate) {
            conSpeed = (float) bitrateEstimate / 1000000;
            if (conSpeed > 0) {
                SpeedCounter++;
                conSpeedAVG += conSpeed;
            }

            netActivity = ((float) totalBytesLoaded * 8) / 1000000;
            if (netActivity > 0) {
                NetCounter++;
                NetActivityAVG += netActivity;
            }
        }
    }
}
