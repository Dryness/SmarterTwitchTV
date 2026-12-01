/* VOD seeking with the D-pad (#52): Left/Right seeks from the Pause row too, rapid taps grow the
 * step like a held key, the burst ends on the executed seek or after a pause, and the step growth
 * can never index past the step table (vod_seek_max default 11 points past its last index).
 * Extracts the real keydown/seek functions from PlayVod.js and drives them on a fake clock. */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const UglifyJS = require('uglify-js');

const NAMES =
    /^PlayVod_(handleKeyDown|handleKeyUp|handleSeekKey|FastBackForward|jumpStart|jumpSteps|SizeClear|jump|RequestFrame|CancelFrame|ScrubHoldBlur|ScrubHoldStart|ScrubHoldRate|ScrubHoldTick|ScrubHoldStop|ArmKeyUp)$/;
const SHOWPANEL_NAMES = /^PlayVod_showPanel$/;
const UIFOCUS_NAMES = /^UIFocus_(Push|Pop|Dispatch|Listener)$/;
const PREVIEW_NAMES =
    /^PlayVod_(jumpTime|ClearProgressJumptime|ProgressBarrUpdateNoAnimation|previews_(success_end|can_preload|apply_pending_sheet|preload_sheet|next_preload_index|sheet_index|tmp_images_load|tmp_images_next|clear|clear_img|move|set_background|carousel_load_img|carousel_hide|carousel_show))$/;
const definitions = [];
const integrationDefs = [];
const previewDefs = [];

if (process.argv.includes('--built')) {
    const ast = UglifyJS.parse(fs.readFileSync('release/githubio/js/main_uncompressed.js', 'utf8'));
    ast.walk(
        new UglifyJS.TreeWalker(node => {
            if (node instanceof UglifyJS.AST_Defun) {
                if (NAMES.test(node.name.name)) definitions.push(node.print_to_string());
                if (SHOWPANEL_NAMES.test(node.name.name) || UIFOCUS_NAMES.test(node.name.name)) {
                    integrationDefs.push(node.print_to_string());
                }
                if (PREVIEW_NAMES.test(node.name.name)) previewDefs.push(node.print_to_string());
            }
        })
    );
    if (definitions.length < 6 || integrationDefs.length < 5 || previewDefs.length < 10) {
        throw new Error('Rebuild first: PlayVod/UIFocus seek definitions missing from generated source');
    }
} else {
    const ast = UglifyJS.parse(fs.readFileSync('app/specific/PlayVod.js', 'utf8'));
    ast.walk(
        new UglifyJS.TreeWalker(node => {
            if (node instanceof UglifyJS.AST_Defun) {
                if (NAMES.test(node.name.name)) definitions.push(node.print_to_string());
                if (SHOWPANEL_NAMES.test(node.name.name)) integrationDefs.push(node.print_to_string());
                if (PREVIEW_NAMES.test(node.name.name)) previewDefs.push(node.print_to_string());
            }
        })
    );
    const focusAst = UglifyJS.parse(fs.readFileSync('app/specific/UIFocus.js', 'utf8'));
    focusAst.walk(
        new UglifyJS.TreeWalker(node => {
            if (node instanceof UglifyJS.AST_Defun && UIFOCUS_NAMES.test(node.name.name)) integrationDefs.push(node.print_to_string());
        })
    );
    if (definitions.length < 6 || integrationDefs.length < 5 || previewDefs.length < 10) {
        throw new Error('PlayVod/UIFocus seek definitions missing from app source');
    }
}

const Settings_jumpTimers = [5, 10, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600];
const Settings_Seek_Time = [250, 500, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000];

let now = 100000; //fake clock, never zero: jumpStart seeds OldTime with getTime()
const timers = new Map(); //id -> {fn, at}
let panelShowing = true;
const focusCalls = [],
    iconNavCalls = [],
    seekCalls = [],
    showPanelCalls = [],
    playerUIShowCalls = [];

function element() {
    return {style: {}};
}

const s = {
    console,
    Math,
    KEY_LEFT: 37,
    KEY_UP: 38,
    KEY_RIGHT: 39,
    KEY_DOWN: 40,
    KEY_ENTER: 13,
    //player state: a 1h VOD, 10 minutes in
    PlayVod_isOn: true,
    Play_isOn: true,
    PlayClip_isOn: false,
    PlayClip_HasVOD: false,
    PlayVod_IsJumping: false,
    PlayVod_PanelY: 0,
    PlayVod_ProgressBaroffset: 0,
    PlayVod_addToJump: 0,
    PlayVod_TimeToJump: 0,
    PlayVod_OldTime: 0,
    PlayVod_jumpCount: 1,
    PlayVod_jump_max_step: 11, //Settings default, one past the last table index
    PlayVod_jumpStepsIncreaseLock: false,
    PlayVod_last_multiplier: '',
    PlayVod_SizeClearID: undefined,
    PlayVod_PressedKeyCode: 0,
    PlayVod_HoldKeyCode: 0,
    PlayVod_HoldDir: 0,
    PlayVod_HoldActive: false,
    PlayVod_ScrubHoldUsed: false,
    PlayVod_HoldRafId: 0,
    PlayVod_HoldStartMs: 0,
    PlayVod_HoldLastMs: 0,
    PlayVod_HoldLastEventMs: 0,
    PlayVod_HoldLastStepRate: -1,
    PlayVod_HoldWatchdogMs: 500,
    PlayVod_LastJumpText: '',
    PlayVod_JumpBaseTime: -1,
    PlayVod_SeekTransition: 'transform 90ms cubic-bezier(0.22, 1, 0.36, 1)',
    Play_seek_previews_holder: element(),
    Main_addEventListener: () => {},
    Main_removeEventListener: () => {},
    Play_DefaultjumpTimers: Settings_jumpTimers,
    Play_DurationSeconds: 3600,
    Play_BufferSize: 60,
    Play_OpenRewind: false,
    Play_ProgresBarrElm: element(),
    Play_BottonIcons_Progress_Steps: element(),
    Play_BottonIcons_Pause: element(),
    Settings_value: {
        vod_seek_min: {defaultValue: 1, values: Settings_jumpTimers.map(String)},
        vod_seek_max: {defaultValue: 11, values: Settings_jumpTimers.map(String)},
        vod_seek_time: {defaultValue: 3} //2000ms growth window
    },
    Settings_jumpTimers,
    Settings_Seek_Time,
    Settings_Obj_default: () => 0,
    STR_JUMPING_STEP: 'Jump ',
    STR_BR: ' ',
    STR_LOCKED: ' locked',
    STR_UP_LOCKED: ' up locked',
    STR_SECONDS: 's',
    Play_timeS: sec => String(Math.floor(sec)),
    Date: function () {
        return {getTime: () => now};
    },
    OSInterface_gettime: () => 600000,
    OSInterface_mseekTo: ms => seekCalls.push(ms),
    Main_IsOn_OSInterface: true,
    Main_setTimeout: (fn, delay, id) => {
        timers.set(id, {fn, at: now + delay});
        return id;
    },
    Main_clearTimeout: id => timers.delete(id),
    Main_setItem: () => {},
    Main_innerHTMLWithEle: () => {},
    Main_isScene2DocVisible: () => true,
    Play_isPanelShowing: () => panelShowing,
    Play_isVodDialogVisible: () => false,
    Play_isEndDialogVisible: () => false,
    UserLiveFeed_isPreviewShowing: () => false,
    Play_screeOn: () => {},
    Play_clearHidePanel: () => {},
    PlayVod_setHidePanel: () => {},
    PlayVod_showPanel: (autoHide, skipPlayerUI) => showPanelCalls.push([autoHide, Boolean(skipPlayerUI)]),
    PlayVod_jumpTime: () => {},
    PlayVod_SaveVodIds: () => {},
    PlayVod_ChaptersSetGame: () => {},
    PlayVod_UpdateRemaining: () => {},
    PlayVod_ProgressBarrUpdate: () => {},
    PlayVod_previews_clear_img: () => {},
    Play_BottomIconsFocus: () => focusCalls.push(s.PlayVod_PanelY),
    Play_BottomLeftRigt: (row, adder) => iconNavCalls.push([row, adder]),
    PlayerUI_Show: mode => playerUIShowCalls.push(mode),
    Chat_Pause: () => {},
    Chat_VodGap: () => 0,
    Chat_Init: () => {}
};
vm.createContext(s);
vm.runInContext(definitions.join('\n'), s);

let checks = 0;
function check(value, message) {
    assert.ok(value, message);
    checks++;
}
function key(code) {
    s.PlayVod_handleKeyDown({keyCode: code, repeat: false, preventDefault: () => {}});
    s.PlayVod_handleKeyUp({keyCode: code});
}
function advance(ms) {
    now += ms;
    for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
            timers.delete(id);
            timer.fn();
        }
    }
}
function reset(panelY) {
    timers.clear();
    focusCalls.length = 0;
    iconNavCalls.length = 0;
    seekCalls.length = 0;
    showPanelCalls.length = 0;
    playerUIShowCalls.length = 0;
    panelShowing = true;
    s.PlayVod_PanelY = panelY;
    s.PlayVod_addToJump = 0;
    s.PlayVod_TimeToJump = 0;
    s.PlayVod_OldTime = 0;
    s.PlayVod_jumpCount = 1;
    s.PlayVod_IsJumping = false;
    s.PlayVod_PressedKeyCode = 0;
    s.PlayVod_HoldKeyCode = 0;
    s.PlayVod_HoldActive = false;
}

/* Left/Right from the Pause row (#52): the panel is open with Pause focused */
reset(1);
key(s.KEY_LEFT);
check(s.PlayVod_PanelY === 0, 'Left from the Pause row moves focus to the seek bar');
check(focusCalls.length === 1 && focusCalls[0] === 0, 'the seek bar is focused when moving off the Pause row');
check(s.PlayVod_addToJump === -10, 'Left from the Pause row seeks by the minimum step');
check(iconNavCalls.length === 0, 'the bottom icon row is not navigated');

reset(1);
key(s.KEY_RIGHT);
check(s.PlayVod_addToJump === 10, 'Right from the Pause row seeks forward by the minimum step');

/* Regression: the seek row and the icon row keep their behavior */
reset(0);
key(s.KEY_LEFT);
check(s.PlayVod_addToJump === -10 && !focusCalls.length, 'Left on the seek row seeks without a focus call');

reset(2);
key(s.KEY_LEFT);
check(iconNavCalls.length === 1 && iconNavCalls[0][0] === 2 && iconNavCalls[0][1] === -1, 'Left on the icon row navigates it');
check(s.PlayVod_addToJump === 0, 'Left on the icon row does not seek');

/* Regression: with the panel hidden Left seeks right away and skips PlayerUI_Show(2) */
reset(0);
panelShowing = false;
key(s.KEY_LEFT);
check(
    showPanelCalls.length === 1 && showPanelCalls[0][0] === true && showPanelCalls[0][1] === true,
    'a hidden panel is shown with skipPlayerUI when seeking directly'
);
check(focusCalls.length === 1 && s.PlayVod_PanelY === 0, 'the seek bar is focused from the hidden panel');
check(s.PlayVod_addToJump === -10, 'Left with the panel hidden seeks right away');

/* Regression: Down from the seek bar still opens the player bar */
panelShowing = true;
reset(0);
key(s.KEY_DOWN);
check(playerUIShowCalls.length === 1 && playerUIShowCalls[0] === 2, 'Down from the seek bar opens the player bar menu');

/* Rapid taps grow the step, same as a held key (#52) */
reset(0);
key(s.KEY_LEFT);
advance(600);
key(s.KEY_LEFT);
check(s.PlayVod_jumpCount === 2, 'a second press within a second grows the step');
check(s.PlayVod_addToJump === -40, 'the burst accumulates the 10s then 30s steps');

reset(0);
key(s.KEY_LEFT);
advance(400);
key(s.KEY_LEFT);
check(s.PlayVod_jumpCount === 2 && s.PlayVod_addToJump === -40, 'rapid taps within 400ms grow the step');

/* A pause of a second ends the burst: the step starts over */
advance(1100);
key(s.KEY_LEFT);
check(s.PlayVod_jumpCount === 1, 'a press after the pause starts from the minimum step');
check(s.PlayVod_addToJump === -50, 'accumulation continues with the reset step');

/* Enter executes the accumulated seek and ends the burst */
reset(0);
key(s.KEY_LEFT);
key(s.KEY_ENTER);
check(seekCalls.length === 1 && seekCalls[0] === 590000, 'Enter seeks to the accumulated position');
check(s.PlayVod_addToJump === 0 && s.PlayVod_jumpCount === 1 && s.PlayVod_OldTime === 0, 'the burst state resets once the seek executes');

/* The step growth can never index past the step table: vod_seek_max default (11) is one past its
 * last index, without the cap the third press below adds undefined and NaNs the accumulator */
s.Play_DefaultjumpTimers = [5, 10, 30];
reset(0);
key(s.KEY_LEFT);
advance(600);
key(s.KEY_LEFT);
advance(600);
key(s.KEY_LEFT);
check(s.PlayVod_jumpCount === 2, 'growth stops at the last table index');
check(s.PlayVod_addToJump === -70, 'the accumulator stays finite at 10s + 30s + 30s');
s.Play_DefaultjumpTimers = Settings_jumpTimers;

/* Integration with real PlayVod_showPanel + UIFocus_Listener (#52):
 * Clean screen Left/Right taps and key-holds must not push PlayerUI onto UIFocus_Stack
 * (which both stole subsequent Left/Right into the bar and latched UIFocus_SuppressedKeys). */
let intPanelShowing = false;
const intPlayerUiCalls = [];
const intContext = Object.assign({}, s, {
    UIFocus_Stack: [],
    UIFocus_SuppressedKeys: {},
    Play_getQualitiesFail: false,
    PlayVod_muted_segments_warn: false,
    Settings_value: Object.assign({}, s.Settings_value, {vod_seek_time: {defaultValue: 1}}),
    Play_isPanelShowing: () => intPanelShowing,
    Play_ForceShowPannel: () => {
        intPanelShowing = true;
    },
    Play_LiveSeekBarSync: () => {},
    PlayVod_SetChapters: () => {},
    PlayVod_RefreshProgressBarrStart: () => {},
    Play_CleanHideExit: () => {},
    PlayerUI_Show: mode => {
        intPlayerUiCalls.push(mode);
        intContext.UIFocus_Push({
            id: 'player',
            handle: ev => ev.keyCode === intContext.KEY_LEFT || ev.keyCode === intContext.KEY_RIGHT
        });
    }
});
vm.createContext(intContext);
vm.runInContext(definitions.concat(integrationDefs).join('\n'), intContext);

const wrappedDown = intContext.UIFocus_Listener('keydown', intContext.PlayVod_handleKeyDown);
const wrappedUp = intContext.UIFocus_Listener('keyup', intContext.PlayVod_handleKeyUp);
function sendIntKey(type, code, repeat) {
    const ev = {keyCode: code, repeat: Boolean(repeat), preventDefault: () => {}, stopImmediatePropagation: () => {}};
    if (type === 'keydown') wrappedDown(ev);
    else wrappedUp(ev);
}
function resetInt() {
    intPanelShowing = false;
    intPlayerUiCalls.length = 0;
    intContext.UIFocus_Stack.length = 0;
    intContext.UIFocus_SuppressedKeys = {};
    intContext.PlayVod_PanelY = 0;
    intContext.PlayVod_addToJump = 0;
    intContext.PlayVod_TimeToJump = 0;
    intContext.PlayVod_OldTime = 0;
    intContext.PlayVod_jumpCount = 1;
    intContext.PlayVod_IsJumping = false;
    intContext.PlayVod_PressedKeyCode = 0;
    intContext.PlayVod_HoldKeyCode = 0;
    intContext.PlayVod_HoldActive = false;
}

resetInt();
sendIntKey('keydown', intContext.KEY_RIGHT);
sendIntKey('keyup', intContext.KEY_RIGHT);
advance(600);
sendIntKey('keydown', intContext.KEY_RIGHT);
sendIntKey('keyup', intContext.KEY_RIGHT);
advance(600);
sendIntKey('keydown', intContext.KEY_RIGHT);
sendIntKey('keyup', intContext.KEY_RIGHT);
check(intPlayerUiCalls.length === 0, 'clean-screen rapid Right taps do not open PlayerUI');
check(intContext.UIFocus_Stack.length === 0, 'clean-screen rapid Right taps keep UIFocus_Stack empty');
check(intContext.PlayVod_addToJump === 100 && intContext.PlayVod_jumpCount === 3, 'clean-screen rapid Right taps ramp 10 -> 40 -> 100');

resetInt();
sendIntKey('keydown', intContext.KEY_RIGHT, false);
check(!intContext.PlayVod_HoldActive && intContext.PlayVod_addToJump === 10, 'clean-screen first Right keydown steps +10s');
advance(100);
sendIntKey('keydown', intContext.KEY_RIGHT, false);
check(intContext.PlayVod_HoldActive, 'clean-screen held Right with repeat=false activates continuous rAF hold');
advance(100);
sendIntKey('keydown', intContext.KEY_RIGHT, false);
check(intContext.PlayVod_HoldActive, 'clean-screen continued held Right keeps continuous rAF hold active');
sendIntKey('keyup', intContext.KEY_RIGHT);
check(!intContext.PlayVod_HoldActive && intContext.PlayVod_IsJumping, 'clean-screen keyup ends hold cleanly while keeping seek pending');
check(intPlayerUiCalls.length === 0, 'clean-screen held Right repeats do not open PlayerUI');
check(intContext.UIFocus_Stack.length === 0, 'clean-screen held Right repeats are not suppressed and keep UIFocus_Stack empty');

sendIntKey('keydown', intContext.KEY_DOWN);
sendIntKey('keyup', intContext.KEY_DOWN);
check(intPlayerUiCalls.length === 1 && intPlayerUiCalls[0] === 2, 'Down from timeline still opens PlayerUI');

resetInt();
sendIntKey('keydown', intContext.KEY_ENTER);
sendIntKey('keyup', intContext.KEY_ENTER);
check(intPlayerUiCalls.length === 1 && intPlayerUiCalls[0] === 2, 'Enter from clean screen still opens PlayerUI');

/* Option 1 fluidity checks: scrub anchoring, smooth CSS transition, sprite cache, bounds, priority preload */
function makeCarouselTile() {
    const classes = new Set(['hideimp']);
    return {
        style: {},
        classList: {
            add: c => classes.add(c),
            remove: c => classes.delete(c),
            contains: c => classes.has(c)
        }
    };
}
function makeFakeImage(loadLog) {
    return {
        _src: '',
        onload: null,
        onerror: null,
        set src(val) {
            this._src = val;
            if (val) loadLog.push({img: this, url: val});
        },
        get src() {
            return this._src;
        }
    };
}

let fakePlayerTimeMs = 600000;
let getTimeCalls = 0;
let appAnimationsSetting = 1;
let previewNow = 100000;
const previewTimers = new Map();
let previewTimerSeq = 1;
const carouselLoadLog = [];
const preloadLog = [];
const tiles = Array.from({length: 7}, makeCarouselTile);
const carouselImgs = Array.from({length: 7}, () => makeFakeImage(carouselLoadLog));
const previewCtx = Object.assign({}, s, {
    PlayVod_IsJumping: false,
    PlayVod_PanelY: 0,
    PlayVod_ProgressBaroffset: 0,
    PlayVod_addToJump: 0,
    PlayVod_TimeToJump: 0,
    PlayVod_OldTime: 0,
    PlayVod_jumpCount: 1,
    PlayVod_jumpStepsIncreaseLock: false,
    PlayVod_JumpBaseTime: -1,
    PlayVod_SeekTransition: 'transform 90ms cubic-bezier(0.22, 1, 0.36, 1)',
    PlayVod_PreviewType: 2,
    PlayVod_ProgresMaxSize: -98.9,
    PlayVod_ProgresMinSize: -0.5,
    PlayVod_ProgresYoffset: '%, -27%)',
    PlayVod_RefreshProgressBarrID: undefined,
    PlayVod_previews_tmp_imagesId: undefined,
    PlayVod_previews_tmp_images_pos: 0,
    PlayVod_previews_preload_anchor: 0,
    PlayVod_previews_last_offset: -1,
    PlayVod_previews_last_time_str: '',
    PlayVod_previews_images_pos: -1,
    PlayVod_previews_tmp_images: [],
    PlayVod_previews_tmp_images_loaded: [],
    PlayVod_previews_tmp_images_requested: [],
    PlayVod_previews_scale: 1,
    scaleFactor: 1,
    Main_vodOffset: 0,
    Main_values: {ChannelVod_vodId: 'vod123'},
    PlayVod_previews_url: 'https://cdn.example/vod123/storyboards/info.json',
    PlayVod_previews_obj: {
        count: 100,
        width: 220,
        height: 124,
        cols: 5,
        rows: 10,
        images: ['vod123-0.jpg', 'vod123-1.jpg']
    },
    seek_previews_carousel_array: tiles,
    seek_previews_carousel_img: carouselImgs,
    seek_previews_carousel_offset: [-3, -2, -1, 0, 1, 2, 3],
    seek_previews_carousel_images_load: [],
    seek_previews_carousel_images_pos: [],
    seek_previews_carousel_images_url: [],
    seek_previews_carousel_pending_url: [],
    seek_previews_carousel_pending_pos: [],
    seek_previews_carousel_loading_url: [],
    Play_seek_previews_holder: element(),
    Play_seek_previews_text: element(),
    Play_BottonIcons_Progress_JumpTo: element(),
    Play_ProgresBarrElm: element(),
    Play_ProgresBarrBufferElm: element(),
    PlayVod_RefreshProgressBarr: () => {},
    Settings_Obj_default: key => (key === 'app_animations' ? appAnimationsSetting : 0),
    Main_setTimeout: (fn, delay, id) => {
        const key = id === undefined ? 't' + previewTimerSeq++ : id;
        previewTimers.set(key, {fn, at: previewNow + delay});
        return key;
    },
    Main_clearTimeout: id => previewTimers.delete(id),
    Date: function () {
        return {getTime: () => previewNow};
    },
    Main_textContentWithEle: () => {},
    Main_clearInterval: () => {},
    STR_JUMP_TIME: 'Jump',
    STR_JUMP_T0: ' to ',
    Play_timeS: sec => String(Math.floor(sec)),
    OSInterface_gettime: () => {
        getTimeCalls++;
        return fakePlayerTimeMs;
    },
    Image: function () {
        return makeFakeImage(preloadLog);
    }
});
function advancePreview(ms) {
    previewNow += ms;
    for (const [id, entry] of [...previewTimers.entries()]) {
        if (entry.at <= previewNow) {
            previewTimers.delete(id);
            entry.fn();
        }
    }
}
vm.createContext(previewCtx);
vm.runInContext(definitions.concat(previewDefs).join('\n'), previewCtx);

/* 1. Scrub base time anchors on first press, obeys app_animations, and handles Down during scrub */
let rectFlushes = 0;
previewCtx.Play_ProgresBarrElm.style.transition = 'none';
previewCtx.Play_ProgresBarrElm.getBoundingClientRect = () => {
    rectFlushes++;
};
previewCtx.PlayVod_jumpStart(1, 0);
check(getTimeCalls === 0 && !previewCtx.PlayVod_IsJumping, 'zero duration does not start a NaN scrub');
previewCtx.PlayVod_jumpStart(1, 3600);
check(rectFlushes === 1, 'transition=none flushes layout once before applying smooth seek glide');
check(getTimeCalls === 1, 'first scrub press reads player position once');
check(previewCtx.PlayVod_TimeToJump === 610, 'initial scrub lands at 610s');
check(
    previewCtx.Play_ProgresBarrElm.style.transition === previewCtx.PlayVod_SeekTransition,
    'progress bar uses smooth seek CSS transition while scrubbing when app_animations is on'
);

/* 25ms ProgressBarrUpdateNoAnimation timer keeps 90ms glide on timeline (PanelY=0), but restores '' on Down (PanelY=1) */
previewCtx.PlayVod_ProgressBarrUpdateNoAnimation(600, 3600, false);
previewCtx.PlayVod_jumpTime(610 / 3600);
advancePreview(30);
check(
    previewCtx.Play_ProgresBarrElm.style.transition === previewCtx.PlayVod_SeekTransition,
    'ProgressBarrUpdateNoAnimation does not clobber 90ms seek glide while scrubbing on timeline'
);
previewCtx.PlayVod_PanelY = 1;
previewCtx.PlayVod_ProgressBarrUpdateNoAnimation(600, 3600, true);
advancePreview(30);
check(
    previewCtx.Play_ProgresBarrElm.style.transition === '',
    'pressing Down during scrub restores default transition instead of leaving transition=none stuck'
);
previewCtx.PlayVod_PanelY = 0;

fakePlayerTimeMs = 605000;
previewCtx.PlayVod_jumpStart(1, 3600);
check(getTimeCalls === 1, 'subsequent scrub presses reuse anchored base time without JNI call');
check(previewCtx.PlayVod_TimeToJump === 640, 'scrub target stays anchored at 600s base (600+10+30=640) despite background playback');
previewCtx.PlayVod_jump();
check(previewCtx.Play_ProgresBarrElm.style.transition === '', 'executing seek restores default progress bar transition');
check(previewCtx.PlayVod_JumpBaseTime === -1 && previewCtx.PlayVod_ProgressBaroffset === 0, 'executing seek resets anchor and hide offset');

/* app_animations=0 keeps transition='none' during scrub and after commit */
appAnimationsSetting = 0;
previewCtx.PlayVod_jumpStart(1, 3600);
check(previewCtx.Play_ProgresBarrElm.style.transition === 'none', 'app_animations off disables seek glide transition');
previewCtx.PlayVod_jump();
check(previewCtx.Play_ProgresBarrElm.style.transition === 'none', 'app_animations off keeps transition=none after seek commit');
appAnimationsSetting = 1;

/* 2. Sprite-sheet cache preserves array indexing, fires zero redundant loads, and prioritizes active sheet */
previewCtx.PlayVod_previews_success_end();
check(preloadLog.length === 1 && preloadLog[0].url === 'https://cdn.example/vod123-0.jpg', 'initial preload starts at sheet 0');

carouselLoadLog.length = 0;
preloadLog.length = 0;
previewCtx.PlayVod_previews_move(0.6, '2160'); // offset 60 -> sheet 1
check(Array.isArray(previewCtx.seek_previews_carousel_images_pos), 'seek_previews_carousel_images_pos remains an array');
const sheet1Requests = preloadLog.filter(entry => entry.url === 'https://cdn.example/vod123-1.jpg');
check(
    sheet1Requests.length === 1 && carouselLoadLog.length === 0,
    'cold sheet 1 issues exactly one deduplicated Image request across all 7 carousel tiles'
);

sheet1Requests[0].img.onload();
check(
    tiles.every(t => !t.classList.contains('hideimp')),
    'all 7 carousel tiles appear together once sheet 1 loads'
);

/* Crossing onto cold sheet 0 hides tiles immediately instead of leaving stale sheet 1 frames frozen */
previewCtx.PlayVod_previews_move(0.1, '360'); // offset 10 -> cold sheet 0
check(
    tiles.every(t => t.classList.contains('hideimp')),
    'tiles hide while crossing onto an unloaded sprite sheet'
);
/* Failed cold sheet load resets requested flag so a later retry can re-fetch */
previewCtx.PlayVod_previews_tmp_images[0].onerror();
check(previewCtx.PlayVod_previews_tmp_images_requested[0] === false, 'preload onerror resets requested flag for retry');
check(
    tiles.every(t => t.classList.contains('hideimp')),
    'failed sheet load keeps tiles hidden'
);
previewCtx.PlayVod_previews_move(0.1, '360');
check(previewCtx.PlayVod_previews_tmp_images_requested[0] === true, 'subsequent scrub retries previously failed sheet');
previewCtx.PlayVod_previews_tmp_images[0].onload();
check(
    tiles.every(t => !t.classList.contains('hideimp')),
    'tiles reveal together once retried sheet 0 finishes loading'
);

carouselLoadLog.length = 0;
previewCtx.PlayVod_previews_move(0.61, '2196'); // back to cached sheet 1
check(carouselLoadLog.length === 0, 'scrubbing onto loaded sheet 1 triggers zero image reloads');

/* Re-opening scrub on the same VOD after clear_img displays cached sprites immediately */
previewCtx.PlayVod_previews_clear_img();
check(
    tiles.every(t => t.classList.contains('hideimp')),
    'clear_img hides carousel tiles'
);
previewCtx.PlayVod_previews_move(0.62, '2232');
check(carouselLoadLog.length === 0, 're-entering scrub on cached sheet triggers zero image reloads');
check(
    tiles.every(t => !t.classList.contains('hideimp')),
    'cached carousel tiles re-show synchronously'
);

/* End-of-VOD bounds hide trailing carousel tiles (+1, +2, +3) */
previewCtx.PlayVod_previews_move(1, '3600');
check(!tiles[3].classList.contains('hideimp'), 'center tile stays visible at end of VOD');
check(
    tiles[4].classList.contains('hideimp') && tiles[5].classList.contains('hideimp') && tiles[6].classList.contains('hideimp'),
    'trailing carousel tiles past count are hidden'
);

/* Single-preview mode clamps holder transform inside [1.1%, 98.9%] */
previewCtx.PlayVod_PreviewType = 1;
previewCtx.PlayVod_previews_move(1, '3600');
check(previewCtx.Play_seek_previews_holder.style.transform === 'translate(98.9%, -1240%)', 'single preview clamps right edge at 98.9%');

/* PlayVod_previews_clear resets URL/cache state for the next VOD; Main_vodOffset fans preload outward */
previewCtx.PlayVod_previews_clear();
check(previewCtx.seek_previews_carousel_images_url.length === 0, 'clear resets cached sprite URLs for next VOD');

preloadLog.length = 0;
previewTimers.clear();
previewCtx.Main_vodOffset = 2160; // resume at 60% -> sheet 1 first, then sheet 0
previewCtx.PlayVod_previews_obj.images = ['vod123-0.jpg', 'vod123-1.jpg'];
previewCtx.PlayVod_previews_success_end();
check(preloadLog.length === 1 && preloadLog[0].url === 'https://cdn.example/vod123-1.jpg', 'resume preload starts at Main_vodOffset sheet 1');
advancePreview(300);
check(preloadLog.length === 2 && preloadLog[1].url === 'https://cdn.example/vod123-0.jpg', 'resume preload fans outward to sheet 0');

/* 3. Option 2: continuous rAF hold-scrubbing + frame-cached Carousel skips */
previewCtx.PlayVod_IsJumping = false;
previewCtx.PlayVod_addToJump = 0;
previewCtx.PlayVod_TimeToJump = 0;
previewCtx.PlayVod_JumpBaseTime = -1;
previewCtx.PlayVod_jumpCount = 1;
previewCtx.PlayVod_OldTime = 0;
previewCtx.PlayVod_PreviewType = 2;
previewCtx.PlayVod_previews_tmp_images_loaded = [true, true];
previewCtx.PlayVod_previews_obj.count = 100;
fakePlayerTimeMs = 600000;
getTimeCalls = 0;
previewTimers.clear();
let hidePanelCount = 0;
let stepHtml = '';
previewCtx.PlayVod_setHidePanel = () => {
    hidePanelCount++;
};
previewCtx.Main_innerHTMLWithEle = (el, html) => {
    if (el === previewCtx.Play_BottonIcons_Progress_Steps) stepHtml = html;
};

/* Initial non-repeat press stays an Option 1 discrete +10s step with 90ms glide */
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
check(!previewCtx.PlayVod_HoldActive, 'initial press does not trigger continuous hold');
check(previewCtx.PlayVod_TimeToJump === 610, 'initial press steps +10s');
check(previewCtx.Play_ProgresBarrElm.style.transition === previewCtx.PlayVod_SeekTransition, 'initial press glides with 90ms transition');

/* OS key-repeat switches to continuous rAF scrub with transition=none */
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: true, preventDefault: () => {}});
check(previewCtx.PlayVod_HoldActive, 'repeat keydown activates continuous rAF scrub');
const jumpAfterInitialRepeat = previewCtx.PlayVod_TimeToJump;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: true, preventDefault: () => {}});
check(previewCtx.PlayVod_TimeToJump === jumpAfterInitialRepeat, 'repeat ticks do not add discrete +10s/+30s chunks while rAF owns scrub');

/* Advancing frames accelerates scrub rate and skips redundant Carousel backgroundPosition writes within same frame */
for (let f = 0; f < 30; f++) {
    if (f % 3 === 0) previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: true, preventDefault: () => {}});
    advancePreview(16);
}
const afterHalfSec = previewCtx.PlayVod_TimeToJump;
check(afterHalfSec > 615 && previewCtx.Play_ProgresBarrElm.style.transition === 'none', 'rAF scrub advances continuously with transition=none');
check(stepHtml.indexOf('/s') !== -1, 'step badge displays live scrub rate in /s');

/* Same-storyboard-frame updates skip carousel DOM work */
const prevBg = tiles[3].style.backgroundPosition;
let bgWrites = 0;
const origTileStyle = tiles[3].style;
tiles[3].style = new Proxy(origTileStyle, {
    set(target, prop, val) {
        if (prop === 'backgroundPosition') bgWrites++;
        target[prop] = val;
        return true;
    }
});
previewCtx.PlayVod_previews_last_offset = -1;
previewCtx.PlayVod_previews_move(0.5, '1800');
check(bgWrites === 1, 'first move to offset 50 writes carousel backgroundPosition once');
previewCtx.PlayVod_previews_move(0.501, '1803');
check(bgWrites === 1, 'subsequent frame in same storyboard slice skips carousel DOM writes');
tiles[3].style = origTileStyle;
tiles[3].style.backgroundPosition = prevBg;

/* Keyup stops continuous scrub cleanly, resets step to 10s, re-arms hide timer, and resumes tap glide */
hidePanelCount = 0;
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
check(!previewCtx.PlayVod_HoldActive && previewCtx.PlayVod_IsJumping, 'keyup ends hold loop while preserving pending target for tap/Enter');
check(hidePanelCount === 1, 'keyup re-arms panel auto-hide timer');
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
check(
    previewCtx.PlayVod_TimeToJump > afterHalfSec + 9 && previewCtx.Play_ProgresBarrElm.style.transition === previewCtx.PlayVod_SeekTransition,
    'subsequent tap after release steps +10s with 90ms glide'
);

/* Android TV WebView repeat=false hold detection: repeated keydowns without keyup enter rAF scrub */
const beforeRepeatFalseHold = previewCtx.PlayVod_TimeToJump;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
check(!previewCtx.PlayVod_HoldActive, 'first repeat=false keydown stays discrete');
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
check(previewCtx.PlayVod_HoldActive, 'second repeat=false keydown without keyup activates continuous rAF scrub');
for (let f = 0; f < 30; f++) {
    if (f % 3 === 0) previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
    advancePreview(16);
}
check(previewCtx.PlayVod_TimeToJump > beforeRepeatFalseHold + 20, 'repeat=false rAF scrub accelerates continuously');
/* Switching to opposite key with repeat=false stops prior hold cleanly and steps once */
const beforeSwitchDir = previewCtx.PlayVod_TimeToJump;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_LEFT, repeat: false, preventDefault: () => {}});
check(
    !previewCtx.PlayVod_HoldActive && previewCtx.PlayVod_TimeToJump === beforeSwitchDir - 10,
    'opposite key with repeat=false stops prior hold and steps once'
);
previewCtx.PlayVod_ScrubHoldBlur();
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_LEFT, repeat: false, preventDefault: () => {}});
check(!previewCtx.PlayVod_HoldActive, 'blur clears pressed key tracking so next press stays a discrete tap');
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_LEFT});

/* Watchdog auto-stops if repeat events stop arriving (e.g. swallowed keyup) */
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_LEFT, repeat: true, preventDefault: () => {}});
check(previewCtx.PlayVod_HoldActive, 'left repeat activates reverse hold');
advancePreview(600);
check(!previewCtx.PlayVod_HoldActive, 'watchdog auto-stops hold if 500ms passes without repeat or keyup');

/* Boundary clamping at 0 and duration - 1 */
previewCtx.PlayVod_TimeToJump = 2;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_LEFT, repeat: true, preventDefault: () => {}});
for (let f = 0; f < 20; f++) {
    previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_LEFT, repeat: true, preventDefault: () => {}});
    advancePreview(50);
}
check(previewCtx.PlayVod_TimeToJump === 0, 'reverse hold clamps cleanly at 0');
/* A hold resting at the edge still ends on the watchdog when the keyup is lost */
advancePreview(600);
check(!previewCtx.PlayVod_HoldActive, 'watchdog still ends a hold clamped at the edge when the keyup is lost');
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_LEFT});

/* A tap re-arms the keyup listener: Play_handleKeyUpEndClear / Play_HideControlsDialog restore only keydown,
 * and without the keyup the next tap would be read as a held key */
const keyupArms = [];
const savedAddListener = previewCtx.Main_addEventListener;
previewCtx.Main_addEventListener = (type, fun) => {
    if (type === 'keyup' && fun === previewCtx.PlayVod_handleKeyUp) keyupArms.push(1);
};
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
check(keyupArms.length === 1 && !previewCtx.PlayVod_HoldActive, 'a tap re-arms the keyup listener');
previewCtx.Main_addEventListener = savedAddListener;
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});

/* User settings + step lock govern continuous hold rate */
previewCtx.Play_DurationSeconds = 3600;
previewCtx.PlayVod_jumpStepsIncreaseLock = false;
previewCtx.Settings_value.vod_seek_min.defaultValue = 1; //10s
previewCtx.Settings_value.vod_seek_max.defaultValue = 11; //3600s
previewCtx.Settings_value.vod_seek_time.defaultValue = 3; //2000ms
check(previewCtx.PlayVod_ScrubHoldRate(0) === 36 && previewCtx.PlayVod_ScrubHoldRate(3) === 432, 'default settings keep 36..432s/s curve on 1h VOD');

previewCtx.Settings_value.vod_seek_min.defaultValue = 0; //5s
check(previewCtx.PlayVod_ScrubHoldRate(0) === 18, 'lowering vod_seek_min slows starting hold rate');

previewCtx.Settings_value.vod_seek_min.defaultValue = 1; //10s
previewCtx.Settings_value.vod_seek_max.defaultValue = 3; //60s
check(previewCtx.PlayVod_ScrubHoldRate(10) === 60, 'lowering vod_seek_max caps max hold rate');

previewCtx.Settings_value.vod_seek_max.defaultValue = 11;
previewCtx.Settings_value.vod_seek_time.defaultValue = 0; //250ms
const fastRampMid = previewCtx.PlayVod_ScrubHoldRate(0.25);
previewCtx.Settings_value.vod_seek_time.defaultValue = 11; //10000ms
const slowRampMid = previewCtx.PlayVod_ScrubHoldRate(0.25);
check(fastRampMid > slowRampMid, 'vod_seek_time controls hold acceleration ramp speed');

previewCtx.PlayVod_jumpStepsIncreaseLock = true;
previewCtx.PlayVod_jumpCount = 3; //60s locked
check(
    previewCtx.PlayVod_ScrubHoldRate(0) === 60 && previewCtx.PlayVod_ScrubHoldRate(10) === 60,
    'Up-arrow step lock holds constant at locked step rate'
);
previewCtx.PlayVod_jumpStepsIncreaseLock = false;
previewCtx.Settings_value.vod_seek_min.defaultValue = 1;
previewCtx.Settings_value.vod_seek_max.defaultValue = 11;
previewCtx.Settings_value.vod_seek_time.defaultValue = 3;

/* Direct taps vs D-pad hold scrubbing: CLOSEST_SYNC flag is passed only for hold scrubbing */
const mseekCalls = [];
previewCtx.OSInterface_mseekTo = (ms, scrub) => mseekCalls.push([ms, Boolean(scrub)]);
previewCtx.PlayVod_ClearProgressJumptime(1);
check(!previewCtx.PlayVod_ScrubHoldUsed, 'clearing jump state clears PlayVod_ScrubHoldUsed');

// 1. Discrete tap -> Enter: scrub=false (SeekParameters.DEFAULT)
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
previewCtx.PlayVod_jump();
check(mseekCalls.length === 1 && mseekCalls[0][1] === false, 'discrete tap seek uses SeekParameters.DEFAULT (scrub=false)');

// 2. Hold scrub -> Enter: scrub=true (SeekParameters.CLOSEST_SYNC)
mseekCalls.length = 0;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: true, preventDefault: () => {}});
advancePreview(32);
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
previewCtx.PlayVod_jump();
check(mseekCalls.length === 1 && mseekCalls[0][1] === true, 'D-pad hold scrub seek uses SeekParameters.CLOSEST_SYNC (scrub=true)');
check(!previewCtx.PlayVod_ScrubHoldUsed, 'PlayVod_jump resets PlayVod_ScrubHoldUsed after executing');

// 3. Hold scrub followed by a discrete tap before Enter: reverts to scrub=false
mseekCalls.length = 0;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: true, preventDefault: () => {}});
advancePreview(32);
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
previewCtx.PlayVod_jump();
check(mseekCalls.length === 1 && mseekCalls[0][1] === false, 'discrete tap after hold scrub restores SeekParameters.DEFAULT (scrub=false)');

// 4. Hold scrub left pending, then a chapter picked from the player menu: scrub=false
let chapterEnter = '';
UglifyJS.parse(
    fs.readFileSync(process.argv.includes('--built') ? 'release/githubio/js/main_uncompressed.js' : 'app/specific/PlayEtc.js', 'utf8')
).walk(
    new UglifyJS.TreeWalker(node => {
        if (node instanceof UglifyJS.AST_Assign && node.left.print_to_string() === 'Play_controls[Play_controlsChapters]') {
            const enterKey = node.right.properties.find(p => p.key === 'enterKey');
            chapterEnter = enterKey.value.print_to_string();
        }
    })
);
assert.ok(chapterEnter, 'chapter control enterKey missing from source');
previewCtx.PlayVod_ChaptersArray = [{posMs: 600000}];
mseekCalls.length = 0;
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: false, preventDefault: () => {}});
previewCtx.PlayVod_handleKeyDown({keyCode: previewCtx.KEY_RIGHT, repeat: true, preventDefault: () => {}});
advancePreview(32);
previewCtx.PlayVod_handleKeyUp({keyCode: previewCtx.KEY_RIGHT});
check(previewCtx.PlayVod_ScrubHoldUsed, 'hold scrub is still pending before the chapter is picked');
vm.runInContext('(' + chapterEnter + ').call({defaultValue: 0})', previewCtx);
check(
    mseekCalls.length === 1 && mseekCalls[0][0] === 600000 && mseekCalls[0][1] === false,
    'chapter jump after a pending hold scrub uses SeekParameters.DEFAULT (scrub=false)'
);

console.log(checks + ' VOD seek checks passed');
