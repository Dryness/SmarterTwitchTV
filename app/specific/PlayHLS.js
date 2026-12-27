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

//To pass to Java
var Play_Headers;
//Live
var play_ExtraCodecsValues;

//Preroll retry: token template override used while retrying with an alternate player type;
//single shot, cleared once consumed by PlayHLS_GetToken
var PlayHLS_AdRetryToken = null;
//...and whether that retry asks for a signed-out session (the token request carries no login),
//see PlayHLS_AdSessionAnon
var PlayHLS_AdRetryAnon = false;
//Preroll retry state per playback load (keyed by checkResult): {original, attempt, current}
var PlayHLS_AdRetryStates = {};
//Leave room in the shared APK dispatcher for the player, chat and other streams.
var PlayHLS_AdProbeLimit = 3;
var PlayHLS_AdProbeId = 0;
//Load id of a reload of the stream already playing (an ad escape round or a quality restore,
//see Play_loadData), 0 for a normal open. When every player type serves ads, that reload keeps
//the current playback instead of switching to a new session full of ads
var PlayHLS_AdKeepCurrentId = 0;
//Load id of the running quality restore reload, so a kept one is tried again later
var PlayHLS_AdRestoreLoadId = 0;
//Whether the main player's current session is an autoplay (360p) one, and the channel a
//scheduled quality restore is for: the restore only reloads that stream while it is on 360p
var PlayHLS_AdMainAutoplay = false;
//Whether the main player's current session is a signed-out one. Like the 360p one it is left
//again by a scheduled restore reload, back on the signed-in session (channel points and drops)
var PlayHLS_AdMainAnon = false;
//When the restore last found the signed-in session clean (0: not yet). The switch back waits
//for a second clean probe: a break serves clean playlists between two of its ads
var PlayHLS_AdRestoreCleanAt = 0;
var PlayHLS_AdRestoreChannel = null;

var Play_live_token_prop = 'streamPlaybackAccessToken';
var Play_live_token =
    // '{"operationName":"PlaybackAccessToken_Template","query":"query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!, $platform: String!) ' +
    // '{  streamPlaybackAccessToken(channelName: $login, params: {platform: $platform, playerBackend: \\"mediaplayer\\", playerType: $playerType}) @include(if: $isLive) {    value    signature    __typename  } ' +
    // ' videoPlaybackAccessToken(id: $vodID, params: {platform: $platform, playerBackend: \\"mediaplayer\\", playerType: $playerType}) @include(if: $isVod) {    value    signature    __typename  }}",' +
    //'"variables":{"isLive":true,"login":"%x","isVod":false,"vodID":"","playerType":"mobile","platform":"ios"}}';
    '{"extensions":{"persistedQuery":{"sha256Hash":"ed230aa1e33e07eebb8928504583da78a5173989fadfb1ac94be06a04f3cdbe9","version":1}},' +
    '"operationName":"PlaybackAccessToken","variables":{"isLive":true,"isVod":false,"login":"%x","platform":"web","playerType":"site","vodID":""}}';

var Play_base_live_links =
    'player_backend=mediaplayer&reassignments_supported=true&playlist_include_framerate=true&allow_source=true&fast_bread=false&cdm=wv&acmb=e30%3D&p=%p&play_session_id=%i&player_version=1.13.0&supported_codecs=%c';

var Play_original_live_links = 'https://usher.ttvnw.net/api/channel/hls/';

var Play_live_ttv_lol_links = 'https://api.ttv.lol/playlist/';
var ttv_lol_headers = JSON.stringify([['X-Donate-To', 'https://ttv.lol/donate']]);

var ktwitch_proxy = 'https://api.twitch.hkg.kwabang.net/hls-raw/';

var T1080_proxy = 'https://api1080.ontdb.com/';

var proxy_timeout = 5000;
var proxy_url = '';
var proxy_headers = null;
var proxy_has_parameter = false;
var proxy_has_token = false;

//var proxy_ping_url = 'https://api.ttv.lol/ping';

var use_proxy = false;
var proxy_fail_counter = 0;
var proxy_fail_counter_checker = 0;

//Master playlist cache: what PlayHLS_PlayListUrl fetched per channel|session, so a repeat
//open (channel surfing, the feed preview, a quality restore reload) skips the GQL token mint
//and the usher fetch and starts playback from the cached master within the TTL. Entries also
//record failures (a stale token 403s) with a short backoff so a failing channel does not re-mint
//on every retry. Keyed 'login|session' (a player type, 'anon-' prefixed when its token was
//requested without the login, see PlayHLS_SessionTypeByCheck), insertion ordered so the oldest
//evicts first
var PlayHLS_CacheTtl = 90000;
var PlayHLS_CacheFailBackoff = 15000;
var PlayHLS_CacheMax = 32;
var PlayHLS_MasterCache = {};
var PlayHLS_MasterCacheFail = {};
//playerType used by the token request of an in-flight load, keyed by its CheckId_y so the
//result can be cached under the right type (cleared when it grows past the cache cap), and
//whether that request was signed-out
var PlayHLS_PlayerTypeByCheck = {};
var PlayHLS_AnonByCheck = {};
//Channels whose signed-out session Twitch refused to hand out (subscriber only streams), with
//the time: their signed-out rungs are skipped for a while
var PlayHLS_AnonRefused = {};
var PlayHLS_AnonRefusedMs = 300000;
//Resolve-only prewarm (PlayHLS_Prewarm): per-channel gate so sweeping focus across the feed
//does not mint a token per card; an entry is prewarmed at most once per interval
var PlayHLS_PrewarmInterval = 45000;
var PlayHLS_PrewarmLast = {};
var PlayHLS_PrewarmId = 0;

function PlayHLS_CacheKey(Channel_or_VOD_Id, playerType) {
    return (Channel_or_VOD_Id + '|' + playerType).toLowerCase();
}

//The session a load's token request asked for: its player type, 'anon-' prefixed when the
//request carried no login
function PlayHLS_SessionTypeByCheck(CheckId_y) {
    return (PlayHLS_AnonByCheck[CheckId_y] ? 'anon-' : '') + (PlayHLS_PlayerTypeByCheck[CheckId_y] || 'site');
}

//Forgets the session lookups of the oldest loads once they grow past the cache cap
function PlayHLS_TrimByCheck() {
    var checkKeys = Object.keys(PlayHLS_PlayerTypeByCheck);

    while (checkKeys.length > PlayHLS_CacheMax * 2) {
        var oldest = checkKeys.shift();

        delete PlayHLS_PlayerTypeByCheck[oldest];
        delete PlayHLS_AnonByCheck[oldest];

        checkKeys = Object.keys(PlayHLS_PlayerTypeByCheck);
    }
}

//Whether [channel]'s signed-out session was refused recently
function PlayHLS_AnonRefusedChannel(channel, now) {
    var refusedAt = PlayHLS_AnonRefused[channel];

    if (refusedAt === undefined) return false;

    if (now - refusedAt >= PlayHLS_AnonRefusedMs) {
        delete PlayHLS_AnonRefused[channel];
        return false;
    }

    return true;
}

function PlayHLS_AnonRefuse(channel, now) {
    var refusedKeys = Object.keys(PlayHLS_AnonRefused);

    while (refusedKeys.length > PlayHLS_CacheMax) {
        delete PlayHLS_AnonRefused[refusedKeys.shift()];
        refusedKeys = Object.keys(PlayHLS_AnonRefused);
    }

    PlayHLS_AnonRefused[channel] = now;
}

//A fresh cached master for [Channel_or_VOD_Id] at [playerType], or null; also honors the
//failure backoff (a failed fetch is remembered so retries wait instead of re-minting)
function PlayHLS_CacheGet(Channel_or_VOD_Id, playerType, now) {
    var key = PlayHLS_CacheKey(Channel_or_VOD_Id, playerType);
    var failedAt = PlayHLS_MasterCacheFail[key];

    if (failedAt !== undefined) {
        if (now - failedAt < PlayHLS_CacheFailBackoff) return null;
        delete PlayHLS_MasterCacheFail[key];
    }

    var entry = PlayHLS_MasterCache[key];

    if (!entry) return null;

    if (now - entry.at >= PlayHLS_CacheTtl) {
        delete PlayHLS_MasterCache[key];
        return null;
    }

    return entry;
}

function PlayHLS_CachePut(Channel_or_VOD_Id, playerType, url, responseText, now) {
    var key = PlayHLS_CacheKey(Channel_or_VOD_Id, playerType);
    var existing = PlayHLS_MasterCache[key];

    //An identical master re-put (a cache hit re-enters the result handler) keeps its original
    //fetch time, only new content resets the TTL — otherwise repeated opens would keep a
    //stale master alive forever
    if (existing && existing.url === url && existing.responseText === responseText) return;

    delete PlayHLS_MasterCacheFail[key];
    PlayHLS_MasterCache[key] = {url: url, responseText: responseText, at: now};

    //Oldest entries (first keys) evict first; the active channel's entry is the newest
    var keys = Object.keys(PlayHLS_MasterCache);
    while (keys.length > PlayHLS_CacheMax) {
        delete PlayHLS_MasterCache[keys.shift()];
        keys = Object.keys(PlayHLS_MasterCache);
    }
}

function PlayHLS_CacheFail(Channel_or_VOD_Id, playerType, now) {
    PlayHLS_MasterCacheFail[PlayHLS_CacheKey(Channel_or_VOD_Id, playerType)] = now;
}

//Forgets the cached master of [playerType] when it is still the one at [url] (a newer master
//cached meanwhile stays). Used when the ad probe finds the break in it: serving it again would
//only re-probe the same ad session, the next load of that type has to mint a fresh one
function PlayHLS_CacheDrop(Channel_or_VOD_Id, playerType, url) {
    var key = PlayHLS_CacheKey(Channel_or_VOD_Id, playerType);
    var entry = PlayHLS_MasterCache[key];

    if (entry && (!url || entry.url === url)) delete PlayHLS_MasterCache[key];
}

//Resolve a channel's stream in the background (token mint + master fetch) so pressing OK a
//moment later starts playback from the cache. Called with intent only (feed focus dwell),
//gated per channel so a focus sweep costs at most one resolve per interval
function PlayHLS_Prewarm(Channel_or_VOD_Id) {
    if (!Main_IsOn_OSInterface || !Channel_or_VOD_Id) return;

    var now = new Date().getTime();
    var key = (Channel_or_VOD_Id + '').toLowerCase();
    var last = PlayHLS_PrewarmLast[key];

    if (last !== undefined && now - last < PlayHLS_PrewarmInterval) return;

    PlayHLS_PrewarmLast[key] = now;

    //One entry per channel ever focused; a long session would grow it forever, so evict
    //the oldest (same cap style as the master cache, harmless: an evicted channel can just
    //prewarm again sooner than the interval)
    var prewarmKeys = Object.keys(PlayHLS_PrewarmLast);
    while (prewarmKeys.length > PlayHLS_CacheMax) {
        delete PlayHLS_PrewarmLast[prewarmKeys.shift()];
        prewarmKeys = Object.keys(PlayHLS_PrewarmLast);
    }

    //Prewarm ids walk negative so they can never collide with the playback load ids
    //(timestamps) or the feed check ids the callbacks compare against; they also mark the
    //request as a prewarm for PlayHLS_PlayListUrlResult (see PlayHLS_IsPrewarmCheck)
    PlayHLS_PrewarmId--;
    PlayHLS_GetPlayListAsync(true, Channel_or_VOD_Id, PlayHLS_PrewarmId, PlayHLS_PrewarmId, PlayHLS_PrewarmResult);
}

function PlayHLS_PrewarmResult(result) {
    //The master cache write happens in PlayHLS_PlayListUrlResult for every live fetch,
    //this only has to note failures (already recorded there) and stay quiet
    if (!result) PlayHLS_AdLog('prewarm failed');
}

//The player type a token request template asks for ("site", "embed", ...)
function PlayHLS_PlayerTypeOfToken(tokenTemplate) {
    return tokenTemplate.replace(/^.*"playerType":"(\w+)".*$/, '$1');
}

//Whether a result belongs to a prewarm resolve (its check id walks negative). Prewarms never
//run the ad probe or the player type ladder: they only fill the cache, the open flow
//re-validates whatever is cached when it actually plays the channel
function PlayHLS_IsPrewarmCheck(CheckId_y) {
    return typeof CheckId_y === 'number' && CheckId_y < 0;
}

//VOD
var Play_vod_token_prop = 'videoPlaybackAccessToken';
var Play_vod_token = '{"query":"{videoPlaybackAccessToken(id:\\"%x\\", params:{platform:\\"android\\",playerType:\\"mobile\\"}){value signature}}"}';
var Play_vod_links =
    'https://usher.ttvnw.net/vod/%x.m3u8?nauth=%t&nauthsig=%s&reassignments_supported=true&playlist_include_framerate=true&allow_source=true&cdm=wv&p=%d&supported_codecs=%c';

function PlayHLS_GetPlayListAsync(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess, useUserAuth) {
    // console.log('isLive', isLive);
    // console.log('Channel_or_VOD_Id', Channel_or_VOD_Id);
    // console.log('CheckId_y', CheckId_y);
    // console.log('CheckId_x', CheckId_x);
    // console.log('callBackSuccess', callBackSuccess.name);

    //if at te end of a request the values are different we have a issues
    proxy_fail_counter_checker = proxy_fail_counter;

    if (use_proxy && isLive && !proxy_has_token) {
        PlayHLS_PlayListUrl(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess.name, null, null, true);
    } else if (isLive && !use_proxy && PlayHLS_AdRetryToken) {
        //An ad escape round: the round's session may have a cached master (probed clean
        //within the TTL) that serves it without a new token mint; on a miss the token is
        //minted as before
        if (PlayHLS_MasterCacheGetSynth(Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess.name, PlayHLS_PlayerTypeOfToken(PlayHLS_AdRetryToken), PlayHLS_AdRetryAnon)) {
            //Served from the cache: consume the round's token override so a later normal
            //load mints the default type again (GetToken consumes it on the mint path)
            PlayHLS_AdRetryToken = null;
            PlayHLS_AdRetryAnon = false;
            return;
        }

        PlayHLS_GetToken(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess.name, use_proxy, useUserAuth, PlayHLS_AdRetryAnon);
    } else if (
        isLive &&
        !use_proxy &&
        //Every other live load can start from the cached master and skip the token mint
        //entirely; the synthesized result re-enters PlayHLS_PlayListUrlResult so the ad
        //probe chain and every downstream guard run exactly as on a fresh fetch
        PlayHLS_MasterCacheGetSynth(Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess.name)
    ) {
        return;
    } else {
        PlayHLS_GetToken(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess.name, use_proxy, useUserAuth, false);
    }
}

//Cache hit as a PlayHLS_PlayListUrlResult-shaped request, true when served; CheckId_x may be
//null (Play_loadData passes null), the parseInt in the result handler turns that into NaN
//just like the Java bridge does for the same call. playerType defaults to 'site' (normal
//opens) and is the escape round's type on the retry path, anonymous when that round asks for
//a signed-out session
function PlayHLS_MasterCacheGetSynth(Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess, playerType, anonymous) {
    var type = playerType || 'site';
    var anon = !!anonymous;
    var cached = PlayHLS_CacheGet(Channel_or_VOD_Id, (anon ? 'anon-' : '') + type, new Date().getTime());

    if (!cached) return false;

    //So the result handler's cache write lands back under the serving session (the identical
    //content guard there keeps the original fetch time)
    PlayHLS_PlayerTypeByCheck[CheckId_y] = type;
    PlayHLS_AnonByCheck[CheckId_y] = anon;

    PlayHLS_AdLog('master cache hit for ' + Channel_or_VOD_Id);

    PlayHLS_PlayListUrlResult(
        JSON.stringify({status: 200, url: cached.url, responseText: cached.responseText, checkResult: CheckId_y}),
        CheckId_y,
        '1',
        '0',
        Channel_or_VOD_Id,
        '0',
        CheckId_x === null ? null : String(CheckId_x),
        callBackSuccess
    );

    return true;
}

//Same headers HttpGetSetUserHeader builds for the logged user, built on demand so a retry
//always carries the token as fresh as AddUser_UsernameArray currently holds it
function PlayHLS_UserAuthHeaders() {
    return JSON.stringify([[clientIdHeader, AddCode_backup_client_id], [Bearer_Header, Main_OAuth + AddUser_UsernameArray[0].access_token]]);
}

//The app's client id alone: a token requested with it belongs to no account, and a stream
//opened with such a token usually carries no ad break (the login is what gets them served)
function PlayHLS_AnonHeaders() {
    return JSON.stringify([[clientIdHeader, AddCode_backup_client_id]]);
}

function PlayHLS_GetToken(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess, useProxy, useUserAuth, anonymous) {
    var tokenTemplate = isLive ? PlayHLS_AdRetryToken || Play_live_token : Play_vod_token;
    var playerType = PlayHLS_PlayerTypeOfToken(tokenTemplate);
    var anon = !!anonymous;

    //Remember the type for the result handler's cache write; the map is bounded because the
    //ids are unbounded (timestamps, feed positions, prewarm ids)
    if (isLive) {
        PlayHLS_PlayerTypeByCheck[CheckId_y] = playerType;
        PlayHLS_AnonByCheck[CheckId_y] = anon;

        PlayHLS_TrimByCheck();
    }

    OSInterface_XmlHttpGetFull(
        PlayClip_BaseUrl, //String urlString
        DefaultHttpGetTimeout, //int timeout
        tokenTemplate.replace('%x', Channel_or_VOD_Id), // String postMessage
        'POST', //String Method
        anon ? PlayHLS_AnonHeaders() : useUserAuth && AddUser_UserHasToken() ? PlayHLS_UserAuthHeaders() : Play_Headers, //String JsonHeadersArray
        'PlayHLS_GetTokenResult', //String callback
        CheckId_y, //long checkResult
        isLive ? '1' : '0', //String check_1
        useProxy ? '1' : '0', //String check_2
        Channel_or_VOD_Id.toString(), // String check_3
        null, // reserved for token result String check_4
        CheckId_x, // String check_5
        callBackSuccess, //String callBackSuccess
        null //String callBackError
    );

    //The override is single shot, a next retry (if any) sets it again
    PlayHLS_AdRetryToken = null;
    PlayHLS_AdRetryAnon = false;
}

function PlayHLS_GetTokenResult(result, checkResult, check_1, check_2, check_3, check_4, check_5, callBackSuccess) {
    //console.log('result', result);
    // console.log('checkResult', checkResult);
    // console.log('check_1', check_1);
    // console.log('check_2', check_2);
    // console.log('check_3', check_3);
    // console.log('check_4', check_4);
    // console.log('check_5', check_5);
    // console.log('callBackSuccess', callBackSuccess);

    var isLive = check_1 === '1',
        useProxy = check_2 === '1',
        Channel_or_VOD_Id = check_3,
        CheckId_x = check_5;

    var response = Main_SafeJsonParse(result, null);

    if (response && response.status === 200) {
        var obj = Main_SafeJsonParse(response.responseText, null);

        if (obj && obj.data && obj.data[isLive ? Play_live_token_prop : Play_vod_token_prop]) {
            var tokenObj = obj.data[isLive ? Play_live_token_prop : Play_vod_token_prop];
            var Token = tokenObj.value;
            var Sig = tokenObj.signature;

            PlayHLS_PlayListUrl(isLive, Channel_or_VOD_Id, checkResult, CheckId_x, callBackSuccess, Token, Sig, useProxy);
            return;
        }
    }

    //When a preroll retry fails to get a token, fall back to the original playlist instead
    //of surfacing an error
    if (isLive && PlayHLS_AdRetryFinishOriginal(checkResult, CheckId_x, checkResult, callBackSuccess)) {
        return;
    }

    if (isLive && PlayHLS_AdReloadFailed(checkResult)) return;

    //Same answer as a playlist request that failed: with the id, or who asked can't tell that its load is
    //over (and waits forever), nor that it is an older load that was already replaced
    // prettier-ignore
    eval(callBackSuccess)(// jshint ignore:line
        JSON.stringify({status: 0, responseText: '', checkResult: checkResult}),
        parseInt(CheckId_x),
        parseInt(checkResult)
    );
}

function PlayHLS_CheckToken(tokenString) {
    if (!tokenString) {
        return '0';
    }

    var Token = Main_SafeJsonParse(tokenString, null);

    if (Token && Token.chansub && Token.chansub.restricted_bitrates) {
        var restricted_bitrates = Token.chansub.restricted_bitrates;

        return restricted_bitrates.length ? '1' : '0';
    }

    return '0';
}

function PlayHLS_GetPlayListUrl(isLive, Channel_or_VOD_Id, Token, Sig, useProxy) {
    var url = '',
        headers;

    if (isLive) {
        var randomId = parseInt(Math.random() * 10000000000000000);
        var randomInt = parseInt(Math.random() * 100000000);
        var URL_parameters = Play_base_live_links.replace('%p', randomInt)
            .replace('%i', randomId + '' + randomId)
            .replace('%c', play_ExtraCodecsValues);

        if (useProxy) {
            headers = proxy_headers;

            if (proxy_has_parameter && !proxy_has_token) {
                url = proxy_url + Channel_or_VOD_Id + '.m3u8' + encodeURIComponent('?' + URL_parameters);
            } else {
                url = proxy_url + Channel_or_VOD_Id + '.m3u8?token=' + encodeURIComponent(Token) + '&sig=' + Sig + '&' + URL_parameters;
            }
        } else {
            url = Play_original_live_links + Channel_or_VOD_Id + '.m3u8?token=' + encodeURIComponent(Token) + '&sig=' + Sig + '&' + URL_parameters;
        }
    } else {
        url = Play_vod_links.replace('%x', Channel_or_VOD_Id)
            .replace('%t', encodeURIComponent(Token))
            .replace('%s', Sig)
            .replace('%d', Math.random() * 100000)
            .replace('%c', play_ExtraCodecsValues);
    }

    return {url: url, headers: headers};
}

function PlayHLS_PlayListUrl(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess, Token, Sig, useProxy) {
    // console.log('isLive', isLive);
    // console.log('Channel_or_VOD_Id', Channel_or_VOD_Id);
    // console.log('CheckId_y', CheckId_y);
    // console.log('CheckId_x', CheckId_x);
    // console.log('callBackSuccess', callBackSuccess);
    // console.log('Token', Token);
    // console.log('Sig', Sig);
    // console.log('callBackSuccess', callBackSuccess);

    var urlObj = PlayHLS_GetPlayListUrl(isLive, Channel_or_VOD_Id, Token, Sig, useProxy);

    OSInterface_XmlHttpGetFull(
        urlObj.url, //String urlString
        useProxy ? proxy_timeout : DefaultHttpGetTimeout, //int timeout
        null, // String postMessage
        null, //String Method
        urlObj.headers ? urlObj.headers : null, //String JsonHeadersArray
        'PlayHLS_PlayListUrlResult', //String callback
        CheckId_y, //long checkResult
        isLive ? '1' : '0', //String check_1
        useProxy ? '1' : '0', // String check_2
        Channel_or_VOD_Id, // String check_3
        PlayHLS_CheckToken(Token), // String check_4
        CheckId_x, // String check_5
        callBackSuccess, //String callBackSuccess
        null //String callBackError
    );
}

function PlayHLS_PlayListUrlResult(result, checkResult, check_1, check_2, check_3, check_4, check_5, callBackSuccess) {
    // console.log('result', result);
    // console.log('checkResult', checkResult);
    // console.log('check_1', check_1);
    // console.log('check_2', check_2);
    // console.log('check_3', check_3);
    // console.log('check_4', check_4);
    // console.log('check_5', check_5);
    // console.log('callBackSuccess', callBackSuccess);

    var CheckId_y = checkResult,
        isLive = check_1 === '1',
        useProxy = check_2 === '1',
        Channel_or_VOD_Id = check_3,
        Checked_Token = check_4,
        CheckId_x = check_5,
        response = Main_SafeJsonParse(result, {status: 0});

    if (response.status !== 200) {
        //The cached session is gone (stream ended, token expired), drop the channel's entries
        //and remember the failure so the next minutes' opens re-mint instead of hitting cache
        if (isLive && !useProxy && (response.status === 403 || response.status === 404 || response.status === 410)) {
            PlayHLS_CacheFail(Channel_or_VOD_Id, PlayHLS_SessionTypeByCheck(CheckId_y), new Date().getTime());
        }

        //in case we fail using proxy restart the process without using proxy
        if (isLive && useProxy && PlayHLS_CheckProxyResultFail(response.responseText)) {
            PlayHLS_GetToken(isLive, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess, false, false, !!PlayHLS_AnonByCheck[CheckId_y]);
            return;
        }

        //A signed-out session Twitch refuses (a subscriber only stream) is one rung that failed,
        //not a failed load: the ladder goes on with its next session
        if (isLive && !useProxy && response.status === 403 && PlayHLS_AnonRungRefused(checkResult, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess)) {
            return;
        }

        //When a preroll retry fails to get a playlist, fall back to the original one instead
        //of surfacing an error
        if (isLive && PlayHLS_AdRetryFinishOriginal(checkResult, CheckId_x, CheckId_y, callBackSuccess)) {
            return;
        }

        if (isLive && PlayHLS_AdKeepsCurrent(checkResult) && response.status === 403 && PlayHLS_AnonByCheck[CheckId_y]) {
            //Refused signed-out: the next rounds skip those sessions, as in PlayHLS_AnonRungRefused
            PlayHLS_AnonRefuse(String(Channel_or_VOD_Id).toLowerCase(), new Date().getTime());
        }

        if (isLive && PlayHLS_AdReloadFailed(checkResult)) return;

        result = JSON.stringify({
            status: Checked_Token === '1' ? 1 : response.status,
            responseText: response.responseText,
            checkResult: response.checkResult
        });
    } else {
        if (isLive && !useProxy && Channel_or_VOD_Id) {
            //Cache every live master under the session that minted it, so repeat opens
            //and ladder rounds can skip the token mint within the TTL
            PlayHLS_CachePut(
                Channel_or_VOD_Id,
                PlayHLS_SessionTypeByCheck(CheckId_y),
                response.url,
                response.responseText,
                new Date().getTime()
            );
        }

        if (isLive && !useProxy && PlayHLS_AdFilterOn() && !PlayHLS_IsPrewarmCheck(CheckId_y)) {
            //Before starting playback check that the stream is not serving a preroll; when it is,
            //a token with an alternate player type often gets an ad free playlist for the same
            //stream (the retry happens before playback, never mid stream). A prewarm resolve
            //never probes or ladders — it only fills the cache, the open flow re-validates
            //when it plays, and a ladder here would also schedule the quality restore reload
            //of whatever is playing on the prewarm's behalf
            if (PlayHLS_AdCheckOrRetry(result, checkResult, check_1, check_3, check_5, callBackSuccess)) {
                return;
            }
        }
    }

    // prettier-ignore
    eval(callBackSuccess)(// jshint ignore:line
        result,
       parseInt(CheckId_x),
       parseInt(CheckId_y)
    );

}

//Whether the ad blocking setting is enabled
function PlayHLS_AdFilterOn() {
    return typeof Settings_value !== 'undefined' && Settings_Obj_default('ad_filter') === 1;
}

/**
 * Probes every variant of the just fetched master playlist for ad content, asynchronously;
 * returns true when the caller must wait for the probe (the flow continues from
 * PlayHLS_AdProbeResult), false when playback can proceed with the current result.
 *
 * Ads are stitched per variant and any subset of them can carry the break while the others
 * look clean, so the whole variant list has to be checked, not only the one to be played.
 */
function PlayHLS_AdCheckOrRetry(result, checkResult, check_1, check_3, check_5, callBackSuccess) {
    var responseObj = Main_SafeJsonParse(result, null);
    var variants = PlayHLS_VariantUrls(responseObj ? responseObj.responseText : null);
    var state = PlayHLS_AdRetryStates[checkResult];

    if (!variants.length) {
        if (state) delete PlayHLS_AdRetryStates[checkResult];

        return false;
    }

    if (!state) {
        state = PlayHLS_AdRetryStates[checkResult] = {
            original: result,
            attempt: 0,
            current: result
        };
    } else {
        state.current = result;
    }

    //The session that minted (or cached) this master and its url, so a probe that finds
    //ads can drop it from the cache and the ladder does not mint the same session again
    state.type = PlayHLS_SessionTypeByCheck(checkResult);
    state.masterUrl = responseObj ? responseObj.url : null;
    if (!state.tried) state.tried = {};
    if (!state.originalType) state.originalType = state.type;

    //The autoplay (360p) escape is the last resort. On an apk that would play a preroll, a new
    //open accepts its playlist without probing (it may be ad free) and the quality is restored
    //once the ad break is over. A reload of the stream already playing probes it like the
    //others, it only switches to an ad free session; so does a new open on an apk that holds
    //prerolls, it falls back to the full quality session instead (see PlayHLS_AdProbeResult)
    if (state.attempt === PlayHLS_AdLadder().length && !PlayHLS_AdKeepsCurrent(checkResult) && !PlayHLS_AdApkHoldsPrerolls()) {
        PlayHLS_AdLog('accepting the autoplay playlist without probing');

        delete PlayHLS_AdRetryStates[checkResult];
        PlayHLS_AdRetryFinish(result, check_5, checkResult, callBackSuccess, 'autoplay');

        return true;
    }

    state.playlist = responseObj.responseText;
    state.variants = variants;
    state.pending = {};
    state.nextVariant = 0;
    state.remaining = variants.length;

    PlayHLS_AdLog('probing for ads, the ' + state.type + ' session (' + variants.length + ' variants)');

    for (var i = 0; i < Math.min(PlayHLS_AdProbeLimit, variants.length); i++) {
        PlayHLS_AdProbeNext(state, checkResult, check_1, check_3, check_5, callBackSuccess);
    }

    return true;
}

function PlayHLS_AdProbeNext(state, checkResult, check_1, check_3, check_5, callBackSuccess) {
    //Retries reuse checkResult. Give each request its own id so a late reply cannot
    //complete a variant of the next master, even when it occupies the same slot.
    var id = String(++PlayHLS_AdProbeId);
    var index = state.nextVariant++;

    state.pending[id] = index + 1;
    OSInterface_XmlHttpGetFull(
        state.variants[index],
        DefaultHttpGetTimeout,
        null,
        null,
        null,
        'PlayHLS_AdProbeResult',
        checkResult,
        check_1,
        '0',
        check_3,
        id,
        check_5,
        callBackSuccess,
        null
    );
}

//Whether the ads of a media playlist are over: Twitch keeps a finished ad and its markers at the
//head of the playlist for about 30 seconds while live content queues up behind it. The apk filter
//strips them, so the session is as good as an ad free one once enough live segments follow
//Twitch's live marker. A new player needs two to start on, with "Buffer through ads" it starts
//6.5 seconds into the window on APK 408–410 and needs four. APK 411 adapts to the available window. Cue brackets have no such
//marker, those always count as ads
function PlayHLS_AdIsOver(playlist, recheck) {
    if (Main_A_includes_B(playlist, '#EXT-X-CUE-OUT') || Main_A_includes_B(playlist, '#EXT-X-SCTE35-OUT')) return false;

    var lines = playlist.split('\n');
    //A backup that has aged out all ad markers may have no source marker at all.
    var afterLiveMarker = recheck && !Main_A_includes_B(playlist, 'stitched') && !Main_A_includes_B(playlist, 'Amazon|');
    var liveSegments = 0;
    var waitingForUri = false;

    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();

        if (line.indexOf('#EXT-X-DATERANGE') === 0) {
            if (Main_A_includes_B(line, 'twitch-stitched-ad')) {
                afterLiveMarker = false;
                liveSegments = 0;
            } else if (Main_A_includes_B(line, 'twitch-stream-source')) {
                //During an ad the same marker names the ad
                afterLiveMarker = Main_A_includes_B(line, 'X-TV-TWITCH-STREAM-SOURCE="live"');
                liveSegments = 0;
            }
        } else if (line.indexOf('#EXTINF') === 0) {
            if (waitingForUri) return false;
            if (afterLiveMarker && line.substring(line.indexOf(',') + 1).trim() === 'live') {
                //Count only complete segments when deciding to interrupt the held player.
                if (recheck) waitingForUri = true;
                else liveSegments++;
            } else liveSegments = 0;
        } else if (waitingForUri && line && line.charAt(0) !== '#') {
            if (Main_A_includes_B(line, 'stitched-ad')) return false;
            waitingForUri = false;
            liveSegments++;
        }
    }

    if (waitingForUri || liveSegments < 2) return false;

    return liveSegments >= 4 || PlayHLS_AdApkNumber() >= 411 || !PlayHLS_AdApkHasShield() || Settings_Obj_default('ad_shield') !== 1;
}

function PlayHLS_AdProbeResult(result, checkResult, check_1, check_2, check_3, check_4, check_5, callBackSuccess) {
    if (check_1 === 'held') {
        PlayHLS_AdRecheckResult(result, check_4);
        return;
    }

    var state = PlayHLS_AdRetryStates[checkResult];

    if (!state || !state.pending || !Object.prototype.hasOwnProperty.call(state.pending, check_4)) return;

    var slot = state.pending[check_4];
    delete state.pending[check_4];
    state.remaining--;

    var live = check_1 === '1' && check_2 !== '1';
    var status = 0;
    var hasAds = false;

    try {
        var response = JSON.parse(result);

        //'#EXT-X-CUE-OUT' is the SCTE-35 bracket some edge nodes emit without the
        //'stitched' DATERANGE, so a pure-SCTE pod must still count as ads
        status = response.status;
        hasAds =
            live &&
            status === 200 &&
            (Main_A_includes_B(response.responseText, 'stitched') ||
                Main_A_includes_B(response.responseText, 'Amazon|') ||
                Main_A_includes_B(response.responseText, '#EXT-X-CUE-OUT')) &&
            !PlayHLS_AdIsOver(response.responseText);
    } catch (error) {
        hasAds = false;
    }

    PlayHLS_AdLog('probe variant ' + slot + '/' + state.variants.length + ' http ' + status + (hasAds ? ' found ads' : ' no ads'));

    if (!hasAds && state.remaining) {
        if (state.nextVariant < state.variants.length) PlayHLS_AdProbeNext(state, checkResult, check_1, check_3, check_5, callBackSuccess);
        return;
    }

    //The first hit retires all outstanding requests before a cached retry can start.
    state.pending = null;

    if (!hasAds) {
        //Ad free (or unknowable), play this playlist
        var current = state.current;

        delete PlayHLS_AdRetryStates[checkResult];

        //An escape round that finds an ad free session while the picture still plays (the apk has
        //stream buffered ahead of the break) keeps it for the freeze instead of switching now,
        //see Play_AdCleanKept. Not the quality restore, it wants the full quality session it
        //found, nor a full quality session for a stream that is on 360p already
        var isRestore = String(checkResult) === String(PlayHLS_AdRestoreLoadId);
        var from360p = PlayHLS_AdMainAutoplay && state.type !== 'autoplay';

        //The signed-in session looks clean again: one clean probe is not enough, a break
        //serves clean playlists between two of its ads, the switch back waits for a second one
        if (isRestore && PlayHLS_AdMainAnon && !PlayHLS_AdRestoreCleanAt) {
            PlayHLS_AdRestoreCleanAt = new Date().getTime();
            PlayHLS_AdKeepCurrent(checkResult, 'the signed-in session is clean, switching back once it still is');
            return;
        }

        if (PlayHLS_AdKeepsCurrent(checkResult) && !isRestore && !from360p && Play_AdCleanKept(check_3, state.type)) {
            PlayHLS_AdKeepCurrent(checkResult, 'ad free ' + state.type + ' session found, keeping it in case the picture freezes');
            return;
        }

        //A clean autoplay session (a ladder end, or the autoplay escape round's own first try)
        //is still 360p, PlayHLS_AdRetryFinish schedules the quality restore
        PlayHLS_AdRetryFinish(current, check_5, checkResult, callBackSuccess, state.type);
        return;
    }

    //This session carries the break: a later escape round or open must mint a fresh session
    //of this kind instead of re-probing it from the cache
    if (
        callBackSuccess === 'Play_loadDataResult' &&
        checkResult === Play_loadDataId &&
        checkResult !== PlayHLS_AdRestoreLoadId &&
        state.type !== 'autoplay' &&
        PlayHLS_AdApkHoldsPrerolls()
    ) {
        PlayHLS_AdRemember(state, check_3, slot);
    }
    PlayHLS_CacheDrop(check_3, state.type, state.masterUrl);
    state.tried[state.type] = true;

    //The restore found the signed-in session still in a break: stay on the signed-out one and
    //look again later, another signed-out session would only reload the picture for nothing
    if (String(checkResult) === String(PlayHLS_AdRestoreLoadId) && PlayHLS_AdMainAnon) {
        PlayHLS_AdRestoreCleanAt = 0;
        PlayHLS_AdKeepCurrent(checkResult, 'the signed-in session still has ads, staying on the signed-out one');
        return;
    }

    var next = PlayHLS_AdLadderNext(state, checkResult, check_3, check_5, callBackSuccess);

    if (!next) PlayHLS_AdLadderExhausted(state, checkResult, check_5, callBackSuccess);
}

//A rejected master stays out of the normal cache. For the main player only, keep the exact
//variant that showed ads so a freeze can be escaped without minting another viewer session.
function PlayHLS_AdRemember(state, channel, slot) {
    var now = new Date().getTime();
    var cached = PlayHLS_CacheGet(channel, state.type, now);

    if (!state.rejected) state.rejected = [];
    state.rejected.push({
        type: state.type,
        result: state.current,
        playlist: state.playlist,
        variants: state.variants,
        dirty: state.variants[slot - 1],
        expires: (cached && cached.responseText === state.playlist ? cached.at : now) + PlayHLS_CacheTtl
    });
    state.channel = channel;
}

//Only arm after the ordinary search has run out. A preroll starts on the original master,
//a midroll keeps the current one. In either case Android already monitors that master.
function PlayHLS_AdArmRecheck(state, checkResult) {
    if (!state.rejected || checkResult !== Play_loadDataId || Play_data.data[6] !== state.channel || !Play_data.playlist) return;

    var candidates = state.rejected.filter(function (candidate) {
        return candidate.playlist !== Play_data.playlist;
    });

    if (!candidates.length) return;

    //The first native reload request on a preroll arrives as soon as the player opens.
    //Count the search we just finished as a round on this playlist, so that request
    //does not discard the backups and immediately mint the same set of sessions.
    if (Play_AdBlockReloadLastPlaylist !== Play_data.playlist) {
        Play_AdBlockReloadLast = new Date().getTime();
        Play_AdBlockReloadLastPlaylist = Play_data.playlist;
    }

    Play_AdRecheckStop();
    Play_AdRecheck = {
        id: checkResult,
        channel: state.channel,
        playlist: Play_data.playlist,
        candidates: candidates,
        pending: {}
    };
    if (Play_AdHeld[0]) PlayHLS_AdRecheckPoll(Play_AdRecheck);
}

function PlayHLS_AdRecheckActive(watch) {
    if (!watch || watch !== Play_AdRecheck) return false;
    if (
        Play_AdHeld[0] &&
        Play_isOn &&
        watch.id === Play_loadDataId &&
        watch.channel === Play_data.data[6] &&
        watch.playlist === Play_data.playlist &&
        !Play_isEndDialogVisible() &&
        !use_proxy &&
        PlayHLS_AdFilterOn()
    ) {
        return true;
    }

    Play_AdRecheckStop();
    return false;
}

//Rotate through full-quality backups, giving a first clean look priority for confirmation.
//An unanswered request must not keep the queue stuck if the bridge loses a callback.
function PlayHLS_AdRecheckPoll(watch) {
    if (!PlayHLS_AdRecheckActive(watch)) return;

    watch.pending = {};
    watch.queue = [];
    var now = new Date().getTime();
    while (watch.candidates.length && watch.queue.length < PlayHLS_AdProbeLimit) {
        var candidate = watch.candidates.shift();

        if (now < candidate.expires && !(PlayHLS_AdSessionAnon(candidate.type) && PlayHLS_AnonRefusedChannel(watch.channel, now))) {
            candidate.failed = false;
            candidate.remaining = 0;
            watch.queue.push({candidate: candidate, url: candidate.dirty});
        }
    }

    if (!watch.queue.length) {
        Play_AdRecheckStop();
        return;
    }

    PlayHLS_AdRecheckSend(watch);
}

function PlayHLS_AdRecheckSend(watch) {
    while (watch.queue.length && Object.keys(watch.pending).length < PlayHLS_AdProbeLimit) {
        var task = watch.queue.shift();
        if (task.candidate.failed) continue;

        var id = String(++PlayHLS_AdProbeId);
        watch.pending[id] = task;
        //Reuse the existing bridge callback. The 'held' tag separates these replies from
        //normal opens, for which a failed probe is allowed to fall through to playback.
        OSInterface_XmlHttpGetFull(
            task.url, 3000, null, null, null, 'PlayHLS_AdProbeResult', watch.id, 'held', '0', watch.channel, id, null, null, null
        );
    }

    var pending = Object.keys(watch.pending).length;
    if (!pending && !watch.candidates.length) {
        Play_AdRecheckStop();
        return;
    }

    //Give the bridge time for both connect and read timeouts. Once every reply is in,
    //allow the live window to advance by at least one typical two-second segment.
    watch.timer = Main_setTimeout(
        function () {
            PlayHLS_AdRecheckPoll(watch);
        },
        pending ? 7000 : 3000,
        watch.timer
    );
}

//Require a real moving live window. A timeout, an HTML error or a cached copy of the
//same playlist is never evidence that a frozen player should switch sessions.
function PlayHLS_AdLiveSequence(text) {
    if (typeof text !== 'string' || text.indexOf('#EXTM3U') !== 0 || text.indexOf('#EXT-X-ENDLIST') !== -1) return null;
    var sequence = /^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$/m.exec(text);
    if (!sequence || !PlayHLS_AdIsOver(text, true)) return null;

    return parseInt(sequence[1], 10);
}

function PlayHLS_AdRecheckResult(result, id) {
    var watch = Play_AdRecheck;
    if (!watch || !Object.prototype.hasOwnProperty.call(watch.pending, id) || !PlayHLS_AdRecheckActive(watch)) return;

    var task = watch.pending[id];
    delete watch.pending[id];

    var candidate = task.candidate;
    var response = Main_SafeJsonParse(result, null);
    if (candidate.failed) {
        PlayHLS_AdRecheckSend(watch);
        return;
    }

    var sequence = response && response.status === 200 ? PlayHLS_AdLiveSequence(response.responseText) : null;

    if (new Date().getTime() >= candidate.expires || !response || response.status !== 200) {
        candidate.failed = true;
    } else if (sequence === null) {
        //Still in the break, possibly on a different quality. Start confirmation over.
        candidate.failed = true;
        candidate.sequence = null;
        candidate.dirty = task.url;
        watch.candidates.push(candidate);
    } else {
        if (task.url === candidate.dirty) {
            if (typeof candidate.sequence !== 'number') {
                candidate.sequence = sequence;
                watch.candidates.unshift(candidate);
            } else if (sequence <= candidate.sequence) {
                //Don't let a stale CDN response monopolize a slot or lower the high-water mark.
                watch.candidates.push(candidate);
            } else {
                //Ads can differ by quality. Revalidate every other variant before switching.
                candidate.remaining = candidate.variants.length;
                candidate.variants.forEach(function (url) {
                    if (url !== candidate.dirty) watch.queue.push({candidate: candidate, url: url});
                });
            }
        }

        if (candidate.remaining && --candidate.remaining === 0) {
            Play_AdRecheckStop();
            PlayHLS_AdLog('resuming on the recovered ' + candidate.type + ' session');
            PlayHLS_AdRetryFinish(candidate.result, null, watch.id, 'Play_loadDataResult', candidate.type);
            return;
        }
    }

    PlayHLS_AdRecheckSend(watch);
}

//No session left to try: a reload of the stream already playing keeps it, a new open starts
//the full quality session the apk holds on its preroll (an older apk plays it with ads)
function PlayHLS_AdLadderExhausted(state, checkResult, CheckId_x, callBackSuccess) {
    if (PlayHLS_AdKeepsCurrent(checkResult)) {
        PlayHLS_AdKeepCurrent(checkResult, 'every player type is serving ads, keeping the current playback');
        PlayHLS_AdArmRecheck(state, checkResult);
        return;
    }

    delete PlayHLS_AdRetryStates[checkResult];

    if (PlayHLS_AdApkHoldsPrerolls()) {
        //The apk waits paused on a preroll instead of playing it: start the full quality
        //session, the oldest one (its preroll ends first), it goes live at full quality once
        //the preroll is over instead of staying on 360p
        PlayHLS_AdLog('no ad free player type found, holding the full quality session on its preroll');
        PlayHLS_AdRetryFinish(state.original, CheckId_x, checkResult, callBackSuccess, state.originalType);
        PlayHLS_AdArmRecheck(state, checkResult);
        return;
    }

    //No ad free token found, play the latest playlist (the preroll plays, but without any
    //playback error thanks to the apk side filter fail open)
    PlayHLS_AdLog('no ad free player type found, playing with ads');
    PlayHLS_AdRetryFinish(state.current, CheckId_x, checkResult, callBackSuccess, state.type);
}

//The sessions tried after the first one, in order. A session is a player type, prefixed
//'anon-' when its token is requested without the login: during an ad break every signed-in
//session serves it, signed-out ones often don't, and less often so as "popout" than as "site"
//(both were watched through several breaks on device and from a probe), so popout goes first.
//Without a login the first session is signed-out already, so only the player types are rotated.
//"autoplay" (360p) stays the last
function PlayHLS_AdLadder() {
    return AddUser_UserHasToken()
        ? ['anon-popout', 'anon-site', 'anon-mobile_web', 'embed', 'popout', 'mobile_web', 'autoplay']
        : ['embed', 'popout', 'mobile_web', 'autoplay'];
}

//Whether a session's token is requested without the login
function PlayHLS_AdSessionAnon(session) {
    return typeof session === 'string' && session.indexOf('anon-') === 0;
}

//The player type a session asks its token for
function PlayHLS_AdSessionPlayerType(session) {
    return PlayHLS_AdSessionAnon(session) ? session.slice(5) : session;
}

//Steps a probe ladder to its next session: [state.attempt] (1-based in the ladder) moves past
//the sessions already tried and the signed-out ones of a channel that refuses them, then that
//session is minted (or taken from the master playlist cache) and probed. Returns false when
//no session is left to try
function PlayHLS_AdLadderNext(state, checkResult, check_3, check_5, callBackSuccess) {
    var ladder = PlayHLS_AdLadder();
    var refused = PlayHLS_AnonRefusedChannel(check_3, new Date().getTime());

    if (!state.tried) state.tried = {};

    state.attempt++;

    while (state.attempt <= ladder.length && (state.tried[ladder[state.attempt - 1]] || (refused && PlayHLS_AdSessionAnon(ladder[state.attempt - 1])))) {
        state.attempt++;
    }

    if (state.attempt > ladder.length) return false;

    var session = ladder[state.attempt - 1];
    var playerType = PlayHLS_AdSessionPlayerType(session);

    PlayHLS_AdLog('retrying with the ' + session + ' session');

    //The rung's session may already hold a cached master (probed clean within the TTL): serve
    //it and the probe re-validates its variants, skipping only the token mint. A miss mints the
    //rung's fresh session as before. callBackSuccess is the callback name string at this
    //depth, the synth takes it as-is
    if (PlayHLS_MasterCacheGetSynth(check_3, checkResult, parseInt(check_5), callBackSuccess, playerType, PlayHLS_AdSessionAnon(session))) return true;

    PlayHLS_AdRetryToken = Play_live_token.replace('"playerType":"site"', '"playerType":"' + playerType + '"');
    PlayHLS_AdRetryAnon = PlayHLS_AdSessionAnon(session);

    PlayHLS_GetToken(true, check_3, checkResult, parseInt(check_5), callBackSuccess, false, false, PlayHLS_AdRetryAnon);

    return true;
}

//The usher refused the signed-out session of a ladder rung (a subscriber only stream): the
//channel's signed-out rungs are skipped for a while and the ladder goes on with its next
//session. False when this answer is not such a rung (the caller handles the failure)
function PlayHLS_AnonRungRefused(checkResult, Channel_or_VOD_Id, CheckId_y, CheckId_x, callBackSuccess) {
    var state = PlayHLS_AdRetryStates[checkResult];

    if (!state || !PlayHLS_AnonByCheck[CheckId_y]) return false;

    PlayHLS_AnonRefuse(String(Channel_or_VOD_Id).toLowerCase(), new Date().getTime());
    PlayHLS_AdLog('the signed-out session of ' + Channel_or_VOD_Id + ' was refused, trying the next session');

    if (!PlayHLS_AdLadderNext(state, checkResult, Channel_or_VOD_Id, CheckId_x, callBackSuccess)) {
        PlayHLS_AdLadderExhausted(state, checkResult, CheckId_x, callBackSuccess);
    }

    return true;
}

//After an autoplay (360p) or a signed-out escape, reload the current stream once the ad break
//should be over, restoring the normal quality, player type and the signed-in session. The first
//try comes early, a break is often over by then, the ones after a try that still found ads
//follow at a slower pace
var PlayHLS_AdRestoreScheduled = false;
var PlayHLS_AdRestoreFirstMs = 30000;
var PlayHLS_AdRestoreNextMs = 45000;
//While the picture plays on a signed-out session only the switch back waits, so it is looked
//at again sooner; a first clean look is confirmed shortly after
var PlayHLS_AdRestoreAnonNextMs = 15000;
var PlayHLS_AdRestoreConfirmMs = 8000;
function PlayHLS_AdScheduleRestore(delay) {
    if (PlayHLS_AdRestoreScheduled) return;

    PlayHLS_AdRestoreScheduled = true;
    PlayHLS_AdRestoreChannel = typeof Play_data !== 'undefined' && Play_data.data.length > 6 ? Play_data.data[6] : null;
    PlayHLS_AdLog(PlayHLS_AdMainAnon ? 'scheduled the switch back to the signed-in session' : 'scheduled a quality restore reload');

    Main_setTimeout(
        function () {
            PlayHLS_AdRestoreScheduled = false;

            //The main stream left its escape session meanwhile (another channel, a reopen at
            //full quality)
            if ((!PlayHLS_AdMainAutoplay && !PlayHLS_AdMainAnon) || Play_data.data[6] !== PlayHLS_AdRestoreChannel) {
                PlayHLS_AdLog('quality restore not needed anymore');
                return;
            }

            if (typeof Play_loadData === 'function' && Play_isOn && !Play_isEndDialogVisible() && Play_data.data.length > 6) {
                PlayHLS_AdLog(PlayHLS_AdMainAnon ? 'checking whether the signed-in session is clean again' : 'running the quality restore reload');
                //A new session often starts with a preroll on every player type; the restore
                //then keeps the current playback and tries again later
                PlayHLS_AdRetryToken = null;
                PlayHLS_AdRetryAnon = false;

                Play_loadData(false, true);
                PlayHLS_AdRestoreLoadId = Play_loadDataId;
            }
        },
        delay ? delay : PlayHLS_AdRestoreFirstMs
    );
}

//Whether this load reloads the stream already playing (see PlayHLS_AdKeepCurrentId)
function PlayHLS_AdKeepsCurrent(checkResult) {
    return PlayHLS_AdKeepCurrentId !== 0 && String(checkResult) === String(PlayHLS_AdKeepCurrentId);
}

//Ends a reload of the stream already playing without handing anything to playback. The player
//stays on its current session: during a midroll the apk filter holds it on a still frame, a
//360p escape keeps playing. A kept quality restore is scheduled again
function PlayHLS_AdKeepCurrent(checkResult, message) {
    var isRestore = String(checkResult) === String(PlayHLS_AdRestoreLoadId);

    delete PlayHLS_AdRetryStates[checkResult];
    PlayHLS_AdKeepCurrentId = 0;

    PlayHLS_AdLog(message);

    if (isRestore) {
        PlayHLS_AdRestoreLoadId = 0;

        //A first clean look at the signed-in session is confirmed shortly, one that still
        //found ads is looked at again later (sooner on a signed-out session, its picture
        //plays on meanwhile)
        PlayHLS_AdScheduleRestore(
            !PlayHLS_AdMainAnon ? PlayHLS_AdRestoreNextMs : PlayHLS_AdRestoreCleanAt ? PlayHLS_AdRestoreConfirmMs : PlayHLS_AdRestoreAnonNextMs
        );
    }

    Play_AdReloadKept();
}

//A reload of the stream already playing failed before it had any playlist: the picture is still
//there, only the reload is dropped. A stream that really ended is reported by the player itself
function PlayHLS_AdReloadFailed(checkResult) {
    if (!PlayHLS_AdKeepsCurrent(checkResult)) return false;

    PlayHLS_AdKeepCurrent(checkResult, 'the reload failed, keeping the current playback');

    return true;
}

function PlayHLS_AdLog(message) {
    //Main_Log goes through the apk logging bridge, plain console.log never reaches logcat on
    //the Amazon WebView
    Main_Log('[PlayHLS-Ad] ' + message);
}

//Whether a probe response describes a playlist with ad content
/**
 * When a preroll retry is (or was) in flight for this playback load, finishes the flow with the
 * original playlist; returns false when there is nothing to fall back to (the caller proceeds
 * with its normal error handling).
 */
function PlayHLS_AdRetryFinishOriginal(checkResult, CheckId_x, CheckId_y, callBackSuccess) {
    var state = PlayHLS_AdRetryStates[checkResult];

    if (!state || !state.original) return false;

    //The original playlist of a reload had ads (that is why it retried), keep the current
    //playback instead
    if (PlayHLS_AdKeepsCurrent(checkResult)) {
        PlayHLS_AdKeepCurrent(checkResult, 'player type retry failed, keeping the current playback');
        PlayHLS_AdArmRecheck(state, checkResult);
        return true;
    }

    delete PlayHLS_AdRetryStates[checkResult];

    PlayHLS_AdRetryFinish(state.original, CheckId_x, CheckId_y, callBackSuccess, state.originalType);
    PlayHLS_AdArmRecheck(state, checkResult);

    return true;
}

//The feature number of the apk, the last part of its version, 0 in a browser
function PlayHLS_AdApkNumber() {
    if (typeof Main_IsOn_OSInterface === 'undefined' || !Main_IsOn_OSInterface) return 0;

    var parts = String(Main_IsOn_OSInterfaceVersion).split('.');

    return parseInt(parts[parts.length - 1], 10) || 0;
}

//Whether the apk pauses on a preroll instead of playing it (APK 407+, AdPlaylistFilter preroll hold)
function PlayHLS_AdApkHoldsPrerolls() {
    return PlayHLS_AdApkNumber() >= 407;
}

//Whether the apk can start a live main player far enough behind the live edge for the ad filter to
//skip an ad break (APK 408+, see OSInterface_SetAdShield)
function PlayHLS_AdApkHasShield() {
    return PlayHLS_AdApkNumber() >= 408;
}

//Hands a probed playlist to its load; type is the session that minted it. A main player load
//(Play_loadDataResult) remembers whether it is now on an autoplay (360p) or a signed-out
//session, and schedules the restore reload that leaves it again
function PlayHLS_AdRetryFinish(result, CheckId_x, CheckId_y, callBackSuccess, type) {
    if (callBackSuccess === 'Play_loadDataResult') {
        PlayHLS_AdMainAutoplay = type === 'autoplay';
        PlayHLS_AdMainAnon = PlayHLS_AdSessionAnon(type);
        PlayHLS_AdRestoreCleanAt = 0;

        if (PlayHLS_AdMainAutoplay || PlayHLS_AdMainAnon) PlayHLS_AdScheduleRestore();
    }

    // prettier-ignore
    eval(callBackSuccess)(// jshint ignore:line
        result,
        parseInt(CheckId_x),
        parseInt(CheckId_y)
    );
}

//All variant urls of a master playlist, in master order and without duplicates. Ads can be
//stitched into any subset of the variants, so every one of them has to be checked
function PlayHLS_VariantUrls(playlist) {
    var lines = playlist.split('\n');
    var urls = [];

    for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();

        if (line.indexOf('http') === 0 && urls.indexOf(line) === -1) urls.push(line);
    }

    return urls;
}

function PlayHLS_CheckProxyResultFail(responseText) {
    if (Main_A_includes_B(responseText, 'not_found: transcode does not exist')) {
        return false;
    }

    proxy_fail_counter++;

    return true;
}

function PlayHLS_GetPlayListSync(isLive, Channel_or_VOD_Id) {
    //if at te end of a request the values are different we have a issues
    proxy_fail_counter_checker = proxy_fail_counter;

    try {
        return PlayHLS_GetPlayListSyncToken(isLive, Channel_or_VOD_Id, use_proxy);
    } catch (error) {
        console.log(error);
    }

    return null;
}

function PlayHLS_GetPlayListSyncToken(isLive, Channel_or_VOD_Id, useProxy) {
    var tokenObj, Token, Sig;

    if (useProxy && isLive && !proxy_has_token) {
        return PlayHLS_GetPlayListSyncUrl(isLive, Channel_or_VOD_Id, true);
    } else {
        //getToken
        var obj = OSInterface_mMethodUrlHeaders(
            PlayClip_BaseUrl, //urlString
            DefaultHttpGetTimeout / 2, //timeout
            (isLive ? Play_live_token : Play_vod_token).replace('%x', Channel_or_VOD_Id), //postMessage
            'POST', //Method
            0, //checkResult
            Play_Headers //JsonHeadersArray
        );

        if (obj) {
            var response = Main_SafeJsonParse(obj, null);
            if (response && response.status === 200) {
                var tokenResult = Main_SafeJsonParse(response.responseText, null);

                if (tokenResult && tokenResult.data && tokenResult.data[isLive ? Play_live_token_prop : Play_vod_token_prop]) {
                    tokenObj = tokenResult.data[isLive ? Play_live_token_prop : Play_vod_token_prop];
                    Token = tokenObj.value;
                    Sig = tokenObj.signature;

                    return PlayHLS_GetPlayListSyncUrl(isLive, Channel_or_VOD_Id, useProxy, Token, Sig, tokenObj);
                }
            }
        }
    }
    return null;
}

function PlayHLS_GetPlayListSyncUrl(isLive, Channel_or_VOD_Id, useProxy, Token, Sig, tokenObj) {
    var urlObj = PlayHLS_GetPlayListUrl(isLive, Channel_or_VOD_Id, Token, Sig, useProxy);

    var obj = OSInterface_mMethodUrlHeaders(
        urlObj.url, //urlString
        DefaultHttpGetTimeout / 2, //timeout
        null, //postMessage
        null, //Method
        0, //checkResult
        urlObj.headers ? urlObj.headers : null //JsonHeadersArray
    );

    if (obj) {
        var response = Main_SafeJsonParse(obj, null);

        if (response) {
            if (response.status === 200) {
                return obj;
            } else {
                //in case we fail using proxy restart the process without using proxy
                if (isLive && useProxy && PlayHLS_CheckProxyResultFail(response.responseText)) {
                    return PlayHLS_GetPlayListSyncToken(isLive, Channel_or_VOD_Id, false);
                } else {
                    return JSON.stringify({
                        status: PlayHLS_CheckToken(tokenObj) === '1' ? 1 : response.status,
                        responseText: response.responseText,
                        checkResult: response.checkResult
                    });
                }
            }
        }
    }

    return null;
}
