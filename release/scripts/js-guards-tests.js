/* Regression checks for Main_SafeJsonParse, ChatLive WebSocket race + empty-user guards,
 * Sidepannel_KeyEnterUser empty-user guard, Play_StayGetStreamerInfoSucess empty-data guard,
 * PlayClip_updateVodInfoSuccess stale-clip guard, and malformed HTTP/GQL JSON handling. */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const UglifyJS = require('uglify-js');

let checks = 0;
function check(value, label) {
    assert.ok(value, label);
    checks++;
}

function extract(files, wantedSet) {
    const defs = [];
    for (const file of files) {
        UglifyJS.parse(fs.readFileSync(file, 'utf8')).walk(
            new UglifyJS.TreeWalker(node => {
                if (node instanceof UglifyJS.AST_Defun && wantedSet.has(node.name.name)) {
                    defs.push(node.print_to_string());
                }
            })
        );
    }
    return defs.join('\n');
}

/* 1. Main_SafeJsonParse + Main_getItemJson + Main_CheckBasexmlHttpGet + Main_CheckFullxmlHttpGet */
{
    const storage = {bad: '{broken', ok: '{"a":1}'};
    const errors = [];
    const s = {
        localStorage: {getItem: k => (storage.hasOwnProperty(k) ? storage[k] : null)},
        noop_fun: () => {},
        onBad: (key, checkResult, obj) => errors.push([key, obj.status])
    };
    vm.createContext(s);
    vm.runInContext(
        extract(['app/specific/Main.js'], new Set(['Main_SafeJsonParse', 'Main_getItemJson', 'Main_CheckBasexmlHttpGet', 'Main_BasexmlHttpStatus'])),
        s
    );
    check(s.Main_SafeJsonParse('<html>502</html>', null) === null, 'Main_SafeJsonParse returns null on HTML body');
    check(s.Main_SafeJsonParse('', {fallback: 1}).fallback === 1, 'Main_SafeJsonParse returns fallback on empty string');
    check(s.Main_SafeJsonParse('   ', 'fb') === 'fb', 'Main_SafeJsonParse returns fallback on whitespace');
    check(s.Main_SafeJsonParse('{"x":42}').x === 42, 'Main_SafeJsonParse parses valid JSON');
    check(s.Main_getItemJson('bad', {def: true}).def === true, 'Main_getItemJson survives corrupt localStorage');
    check(s.Main_getItemJson('ok', {}).a === 1, 'Main_getItemJson reads valid localStorage');
    s.Main_CheckBasexmlHttpGet('not-json', 'k1', 'noop_fun', 'onBad', 7);
    check(
        errors.length === 1 && errors[0][0] === 'k1' && errors[0][1] === 0,
        'Main_CheckBasexmlHttpGet routes malformed bridge result to error callback'
    );
}

/* 2. ChatLive_loadChatRequest socket ownership race, JoinID cleanup, and empty-user guard */
{
    const sockets = [];
    const timeouts = new Map();
    let seq = 0;
    const privmsgs = [];
    function FakeWS(url) {
        this.url = url;
        this.readyState = 1;
        this.sent = [];
        this.closedWith = null;
        sockets.push(this);
    }
    FakeWS.prototype.send = function (msg) {
        this.sent.push(msg);
    };
    FakeWS.prototype.close = function (code) {
        this.readyState = 3;
        this.closedWith = code;
    };
    const s = {
        WebSocket: FakeWS,
        Chat_Id: [10],
        ChatLive_socket: [null],
        ChatLive_loaded: [false],
        ChatLive_selectedChannel: ['chan_a'],
        ChatLive_JoinID: [0],
        ChatLive_PingId: [0],
        ChatLive_CheckId: [0],
        ChatLive_LatencyId: [0],
        ChatLive_loadChattersId: [0],
        ChatLive_StartSharedId: [0],
        ChatLive_EmoteRefreshId: [0],
        ChatLive_loadBadgesChannelId: 0,
        ChatLive_socketSendCheckID: 0,
        ChatLive_SendPingId: 0,
        ChatLive_ReTryDelay: 1000,
        ChatLive_SetCheckTimout: 1000,
        useToken: [true],
        AddUser_UsernameArray: [],
        STR_CHAT_CONNECTED: 'Connected',
        STR_SPACE_HTML: ' ',
        STR_AS: 'as',
        STR_ANONYMOUS: 'anon',
        Play_ChatDelayPosition: 0,
        noop_fun: () => {},
        Main_A_includes_B: (a, b) => String(a).indexOf(b) !== -1,
        Main_setTimeout: fn => {
            const id = ++seq;
            timeouts.set(id, fn);
            return id;
        },
        Main_clearTimeout: id => timeouts.delete(id),
        Main_setInterval: () => ++seq,
        Main_clearInterval: () => {},
        ChatLive_DelayClear: () => {},
        ChatLive_InsertClear: () => {},
        ChatLive_CheckClear: () => {},
        ChatLive_LineAdd: () => {},
        ChatLive_LineAddErro: () => {},
        ChatLive_LineAddSimple: x => x,
        ChatLive_CheckRoomState: () => {},
        ChatLive_loadChatSuccess: msg => privmsgs.push(msg),
        ChatLive_Check: () => {},
        window: {
            parseIRC: raw => {
                if (raw.indexOf('PING') === 0) return {command: 'PING', params: [raw.slice(5)]};
                if (raw.indexOf('PRIVMSG') === 0) return {command: 'PRIVMSG', params: [raw]};
                return {command: null};
            }
        }
    };
    vm.createContext(s);
    vm.runInContext(
        extract(
            ['app/specific/ChatLive.js'],
            new Set(['ChatLive_loadChatRequest', 'ChatLive_SetCheck', 'ChatLive_reset', 'ChatLive_Close', 'ChatLive_ClearIds'])
        ),
        s
    );
    // Empty user list with useToken=true falls back safely to anonymous instead of throwing TypeError
    s.ChatLive_loadChatRequest(0, 10, false);
    const firstSock = sockets[0];
    firstSock.onopen();
    check(
        firstSock.sent.some(m => m.indexOf('NICK justinfan') === 0),
        'empty AddUser_UsernameArray falls back safely in ChatLive_loadChatRequest'
    );

    // Opening a second socket closes the first and ignores stale callbacks from firstSock
    s.Chat_Id[0] = 11;
    s.ChatLive_selectedChannel[0] = 'chan_b';
    s.ChatLive_loadChatRequest(0, 11, false);
    const secondSock = sockets[1];
    check(firstSock.closedWith === 1000, 'new ChatLive_loadChatRequest closes previous socket');
    firstSock.onmessage({data: 'PRIVMSG stale'});
    firstSock.onmessage({data: 'PING tmi'});
    check(privmsgs.length === 0 && secondSock.sent.length === 0, 'stale socket messages cannot pollute new chat or send on new socket');
    secondSock.onmessage({data: 'PRIVMSG fresh'});
    check(privmsgs.length === 1, 'active socket messages deliver normally');

    // Pending CAP JOIN timeout is cleared on ChatLive_ClearIds / ChatLive_Close
    s.AddUser_UsernameArray = [{name: 'Alice', access_token: 'tok', display_name: 'Alice'}];
    s.Chat_Id[0] = 12;
    s.ChatLive_loadChatRequest(0, 12, false);
    const thirdSock = sockets[2];
    thirdSock.onmessage({data: ''});
    // Simulate CAP path
    s.window.parseIRC = () => ({command: 'CAP', params: []});
    thirdSock.onmessage({data: 'CAP'});
    check(timeouts.size > 0, 'CAP schedules delayed JOIN');
    s.ChatLive_ClearIds(0, true);
    s.ChatLive_Close(0);
    check(s.ChatLive_socket[0] === null, 'ChatLive_Close clears ChatLive_socket slot');
}

/* 3. Sidepannel_KeyEnterUser empty-user guard */
{
    let warned = 0;
    const s = {
        Sidepannel_Sidepannel_Pos: 7,
        AddUser_UsernameArray: [],
        AddUser_UserIsSet: () => false,
        Sidepannel_ShowNoUserWarning: () => warned++,
        Sidepannel_Hide: () => {},
        Main_values: {}
    };
    vm.createContext(s);
    vm.runInContext(extract(['app/specific/Sidepannel.js'], new Set(['Sidepannel_KeyEnterUser'])), s);
    s.Sidepannel_KeyEnterUser();
    s.Sidepannel_Sidepannel_Pos = 3;
    s.Sidepannel_KeyEnterUser();
    check(warned === 2, 'Sidepannel_KeyEnterUser warns safely when no user is configured on pos 3..7');
}

/* 3b. Leaving a live stream, or its end dialog, over a screen that only holds the empty content placeholder */
{
    const stream = id => {
        const data = [];
        data[14] = id;
        return data;
    };
    let shutdowns = 0,
        endDialogShown = false;
    const noop = () => {};
    const s = {
        Main_values: {Main_Go: 7},
        Main_ChannelContent: 13,
        ScreenObj: {7: {screenType: 0, posY: 0, posX: 0, ids: ['thumb'], DataObj: {}}},
        Play_data: {data: stream('23257020'), AutoUrl: 'auto', playlist: 'list'},
        Play_isOn: true,
        Play_MultiEnable: false,
        PlayExtra_PicturePicture: false,
        Play_PreviewVideoEnded: false,
        Play_PreviewId: null,
        Main_IsOn_OSInterface: true,
        Play_HasLive: false,
        UserLiveFeed_FeedPosX: 0,
        UserLiveFeed_FeedHolderDocId: {style: {}},
        Play_EndDialogElem: 'end',
        Settings_Obj_default: key => (key === 'show_live_player' ? 1 : 0),
        Sidepannel_isShowingUserLiveSide: () => false,
        Sidepannel_isShowingUserLive: () => false,
        Main_ThumbOpenIsNull: () => false,
        Main_Set_history: noop,
        OSInterface_getPlaybackState: () => false,
        Play_isVodDialogVisible: () => false,
        Play_ExitDialogVisible: () => true,
        Play_isEndDialogVisible: () => false,
        Play_StayDialogVisible: () => false,
        Play_CleanHideExit: noop,
        Play_hideChat: noop,
        Play_shutdownStream: () => shutdowns++,
        UserLiveFeed_SetHoldUp: noop,
        UserLiveFeed_clearHideFeed: noop,
        UserLiveFeed_FeedRemoveFocus: noop,
        UserLiveFeed_ShowFeed: noop,
        Main_ShowElementWithEle: ele => (endDialogShown = ele === 'end'),
        Main_SaveValues: noop
    };
    vm.createContext(s);
    vm.runInContext(
        extract(
            ['app/specific/Main.js', 'app/specific/PlayEtc.js'],
            new Set([
                'Main_A_equals_B',
                'Play_CheckPreviewLive',
                'Play_CheckPreview',
                'Play_KeyReturnExit',
                'Play_EndCheckPreview',
                'Play_showEndDialog'
            ])
        ),
        s
    );
    const cells = s.ScreenObj[7].DataObj;

    cells['0_0'] = {image: 'splash.png', text: 'No content', empty: true};
    s.Play_KeyReturnExit(false);
    check(shutdowns === 1 && s.Play_PreviewId === null, 'Back leaves the player over an empty screen');
    s.Play_showEndDialog(1);
    check(endDialogShown && s.Play_PreviewVideoEnded === false, 'the end dialog shows over an empty screen');

    delete cells['0_0'];
    s.Play_KeyReturnExit(false);
    check(shutdowns === 2, 'Back leaves the player when the focused cell has no data');

    cells['0_0'] = stream('999');
    s.Play_KeyReturnExit(false);
    check(shutdowns === 3 && s.Play_PreviewId === null, 'another focused channel does not keep the player as its preview');

    cells['0_0'] = stream(23257020);
    s.Play_KeyReturnExit(false);
    check(shutdowns === 4 && s.Play_PreviewId === '23257020', 'the focused channel keeps the player as its preview');
}

/* 4. Play_StayGetStreamerInfoSucess empty-data / corrupt-JSON guard */
{
    const backgrounds = [];
    const s = {
        IMG_404_BANNER: '404.png',
        Play_SetSceneBackground: bg => backgrounds.push(bg)
    };
    vm.createContext(s);
    vm.runInContext(
        extract(['app/specific/Main.js', 'app/specific/PlayEtc.js'], new Set(['Main_SafeJsonParse', 'Play_StayGetStreamerInfoSucess'])),
        s
    );
    s.Play_StayGetStreamerInfoSucess('<html>error</html>');
    s.Play_StayGetStreamerInfoSucess('{"data":[]}');
    check(
        backgrounds.length === 2 && backgrounds[0] === '404.png' && backgrounds[1] === '404.png',
        'Play_StayGetStreamerInfoSucess falls back to 404 banner'
    );
}

/* 5. PlayClip_updateVodInfoSuccess stale-clip & bad-JSON guard */
{
    let innerCalls = 0;
    const s = {
        PlayClip_isOn: true,
        Main_values: {ChannelVod_vodId: 'vod-2', Main_selectedChannelDisplayname: 'Chan'},
        ChannelVod_title: 'old',
        Main_innerHTML: (id, html) => {
            innerCalls++;
            s.title = html;
        },
        Play_controlsOpenVod: 0,
        Play_controls: [{setLabel: html => (s.label = html)}],
        Play_BottonIcons_End_Vod_Img: {},
        Main_VideoSize: '640x360',
        Main_randomImg: '',
        PlayClip_NextImg: () => {}
    };
    vm.createContext(s);
    vm.runInContext(fs.readFileSync('app/thirdparty/twemoji.js', 'utf8'), s);
    vm.runInContext(
        extract(
            ['app/specific/Main.js', 'app/specific/PlayClip.js'],
            new Set(['Main_SafeJsonParse', 'Main_ReplaceLargeFont', 'PlayClip_updateVodInfoSuccess'])
        ),
        s
    );
    s.PlayClip_updateVodInfoSuccess(JSON.stringify({data: [{title: 'stale', thumbnail_url: ''}]}), 'vod-1');
    s.PlayClip_updateVodInfoSuccess('not-json', 'vod-2');
    s.PlayClip_isOn = false;
    s.PlayClip_updateVodInfoSuccess(JSON.stringify({data: [{title: 'after-exit', thumbnail_url: ''}]}), 'vod-2');
    check(innerCalls === 0 && s.ChannelVod_title === 'old', 'PlayClip_updateVodInfoSuccess ignores stale VOD ID, malformed JSON, and exited clips');
    s.PlayClip_isOn = true;
    s.PlayClip_updateVodInfoSuccess(JSON.stringify({data: [{title: '<img src=x onerror=alert(1)>', thumbnail_url: ''}]}), 'vod-2');
    check(innerCalls === 1 && !/<img/.test(s.title) && !/<img/.test(s.label), 'the VOD title of a clip is escaped');
}

/* 6. PlayHLS_GetTokenResult & GDriveBackupAndSyncValidate malformed JSON paths */
{
    const tokenResults = [];
    const s = {
        Play_live_token_prop: 'streamPlaybackAccessToken',
        Play_vod_token_prop: 'videoPlaybackAccessToken',
        PlayHLS_AdRetryFinishOriginal: () => false,
        PlayHLS_AdReloadFailed: () => false,
        onToken: val => tokenResults.push(val),
        Main_HideElement: () => {},
        Settings_DialogShowRestoreBackup: () => {},
        Main_IsOn_OSInterface: false,
        STR_BACKUP_RESTORE_FAIL: 'fail',
        STR_CLOSE_THIS: 'close',
        texts: {},
        Main_textContent: (k, v) => (s.texts[k] = v),
        console: {log: () => {}}
    };
    vm.createContext(s);
    vm.runInContext(
        extract(
            ['app/specific/Main.js', 'app/specific/PlayHLS.js', 'app/specific/BackupSyncSave.js'],
            new Set(['Main_SafeJsonParse', 'PlayHLS_GetTokenResult', 'GDriveBackupAndSyncValidate'])
        ),
        s
    );
    s.PlayHLS_GetTokenResult('<html>502</html>', 1, '1', '0', 'chan', '0', '1', 'onToken');
    s.PlayHLS_GetTokenResult(JSON.stringify({status: 200, responseText: 'truncated'}), 1, '1', '0', 'chan', '0', '1', 'onToken');
    check(
        tokenResults.length === 2 && tokenResults.every(val => JSON.parse(val).status === 0 && JSON.parse(val).checkResult === 1),
        'PlayHLS_GetTokenResult reports a failed load with its id on malformed JSON'
    );
    s.GDriveBackupAndSyncValidate({status: 200, responseText: '<html>502</html>'});
    check(s.texts.backup_body === 'fail', 'GDriveBackupAndSyncValidate shows restore-fail message on malformed JSON');
}

/* 7. PlayVod JSON & stale VOD ID guards */
{
    let lastVodErr = 0,
        noSubCalls = 0,
        clearedImgs = 0,
        updatedPanels = 0;
    const s = {
        PlayVod_isOn: true,
        PlayVod_LastVodLoading: true,
        PlayVod_loadDataId: 55,
        PlayVod_previewsId: 77,
        Main_values: {ChannelVod_vodId: 'vod-new'},
        PlayVod_OpenLastVodError: () => {
            s.PlayVod_LastVodLoading = false;
            lastVodErr++;
        },
        PlayVodNoSub_Try: () => noSubCalls++,
        PlayVod_NotSub: () => {},
        PlayVod_previews_clear_img: () => clearedImgs++,
        PlayVod_updateVodInfoPanel: () => updatedPanels++,
        PlayVod_ProcessChapters: () => {},
        PlayVod_UpdateGameInfoLabels: () => {},
        PlayVod_previews_pre_start: () => {}
    };
    vm.createContext(s);
    vm.runInContext(
        extract(
            ['app/specific/Main.js', 'app/specific/PlayVod.js'],
            new Set([
                'Main_SafeJsonParse',
                'PlayVod_OpenLastVodSuccess',
                'PlayVod_loadDataResult',
                'PlayVod_loadDataResultSub',
                'PlayVod_get_vod_infoResult',
                'PlayVod_previews_success'
            ])
        ),
        s
    );
    s.PlayVod_OpenLastVodSuccess('<html>502</html>');
    check(lastVodErr === 1 && !s.PlayVod_LastVodLoading, 'PlayVod_OpenLastVodSuccess resets loading flag on malformed JSON');
    s.PlayVod_loadDataResult('not-json');
    s.PlayVod_loadDataResultSub('not-json');
    check(noSubCalls === 1, 'PlayVod_loadDataResultSub falls back cleanly on malformed JSON');
    s.PlayVod_get_vod_infoResult({status: 200, responseText: '<html>502</html>'});
    s.PlayVod_get_vod_infoResult({status: 200, responseText: JSON.stringify({data: {video: {id: 'vod-old'}}})});
    check(updatedPanels === 0, 'PlayVod_get_vod_infoResult drops malformed JSON and stale VOD IDs');
    s.PlayVod_previews_success({status: 200, responseText: 'not-json'}, 0, 77);
    check(clearedImgs === 1, 'PlayVod_previews_success clears previews on malformed JSON');
}

/* 8. A failed token request ends the wait of whoever asked, and only of the load it belongs to */
{
    const ended = [];
    const s = {
        PlayHLS_AdRetryFinishOriginal: () => false,
        PlayHLS_AdReloadFailed: () => false,
        Play_live_token_prop: 'a',
        Play_vod_token_prop: 'b',
        PlayVod_isOn: true,
        PlayVod_loadDataId: 10,
        PlayVod_loadDataErrorFinish: () => ended.push('vod'),
        PlayVodNoSub_Try: () => ended.push('sub'),
        PlayVod_NotSub: () => {},
        Play_isOn: true,
        PlayExtra_PicturePicture: true,
        PlayExtra_ResumeId: 20,
        PlayExtra_data: {data: []},
        PlayExtra_loadDataFail: () => ended.push('pip'),
        STR_PLAYER_PROBLEM_2: '',
        Play_MultiEnable: true,
        Play_MultiArray: [{}, {}, {resultId: 30, data: []}, {}],
        Play_MultiStartFail: pos => ended.push('multi' + pos),
        Play_loadDataId: 40,
        Play_StayCheckLiveErrorFinish: () => ended.push('stay')
    };
    vm.createContext(s);
    vm.runInContext(
        extract(
            ['Main', 'PlayHLS', 'PlayVod', 'PlayExtra', 'PlayMulti', 'PlayEtc'].map(name => 'app/specific/' + name + '.js'),
            new Set([
                'Main_SafeJsonParse',
                'PlayHLS_GetTokenResult',
                'PlayVod_loadDataResult',
                'PlayVod_loadDataResultSub',
                'PlayExtra_ResumeResult',
                'PlayExtra_ResumeResultEnd',
                'Play_MultiResult',
                'Play_StayCheckLiveResult',
                'Play_StayCheckLiveResultEnd'
            ])
        ),
        s
    );
    const fail = (id, x, callback, live) => s.PlayHLS_GetTokenResult(JSON.stringify({status: 0}), id, live ? '1' : '0', '0', 'x', null, x, callback);
    const all = offset => {
        fail(10 + offset, null, 'PlayVod_loadDataResult');
        fail(10 + offset, null, 'PlayVod_loadDataResultSub');
        fail(20 + offset, null, 'PlayExtra_ResumeResult', true);
        fail(30 + offset, '2', 'Play_MultiResult', true);
        fail(40 + offset, null, 'Play_StayCheckLiveResult', true);
    };
    all(-1);
    check(!ended.length, 'a failed token request of a replaced load is dropped');
    all(0);
    check(ended.join() === 'vod,sub,pip,multi2,stay', 'a failed token request ends the VOD, picture-in-picture, multistream and stay waits');
}

/* 9. Emote names are shown as text in the picker, the ids still match */
{
    const s = {
        ChatLiveControls_divider: 20,
        Main_DataAttribute: 'data-array',
        IMG_404_BANNER: '404.png',
        document: {
            createElement: () => ({
                attrs: {},
                classList: {add: () => {}},
                setAttribute(key, value) {
                    this.attrs[key] = value;
                }
            })
        }
    };
    vm.createContext(s);
    vm.runInContext(
        extract(['app/specific/Screens.js', 'app/specific/ChatLiveControls.js'], new Set(['Screens_AriaEscape', 'ChatLiveControls_SetEmoteDiv'])),
        s
    );
    const name = '"><img src=x onerror=alert(1)>';
    const div = s.ChatLiveControls_SetEmoteDiv('https://cdn/1', name + '1', name, name, 'https://cdn/1 1x', 0);
    check((div.innerHTML.match(/<img/g) || []).length === 1 && !div.innerHTML.includes('"><img src=x'), 'an emote name adds no html');
    check(div.attrs['data-array'] === name && div.attrs.id === 'chat_emotes' + name + '1', 'what is sent and the id keep the real name');
    const plain = s.ChatLiveControls_SetEmoteDiv('u', 'Kappa25', 'Kappa', 'Kappa', '', 0).innerHTML;
    check(
        plain.includes('id="chat_emotes_nameKappa25"') && plain.includes('>Kappa</div>') && !plain.includes('srcset'),
        'a normal emote is unchanged'
    );
}

console.log(checks + ' JS guard checks passed');
