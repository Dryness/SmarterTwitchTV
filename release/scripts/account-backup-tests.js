/* Account and backup safety: what a failed token check removes, what is kept of an expired account, the
 * Drive merge of favorites and saved streams, and what a failed Drive request may change. Loads the real
 * AddCode.js, AddUser.js and BackupSync*.js.
 * No app init, no network. */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const UglifyJS = require('uglify-js');

let checks = 0;
function check(value, message) {
    assert.ok(value, message);
    checks++;
}

function definitions(file, wanted) {
    const defs = [];
    UglifyJS.parse(fs.readFileSync(file, 'utf8')).walk(
        new UglifyJS.TreeWalker(node => {
            if (node instanceof UglifyJS.AST_Defun && wanted.includes(node.name.name)) defs.push(node.print_to_string());
        })
    );
    assert.strictEqual(defs.length, wanted.length, file + ' misses one of ' + wanted);
    return defs.join('\n');
}

function user(id, token, date) {
    return {id: id, name: 'u' + id, display_name: 'U' + id, access_token: token, date: date || 1000};
}

function history(extra) {
    return Object.assign({live: [], vod: [], clip: []}, extra);
}

function sandbox(users) {
    const s = {console: {log: () => {}}, requests: [], warnings: 0, stored: {}};
    const noop = () => {};
    vm.createContext(s);
    for (const file of ['AddCode', 'AddUser', 'BackupSync', 'BackupSyncBackup', 'BackupSyncRequests', 'BackupSyncRestore', 'BackupSyncSave'])
        vm.runInContext(fs.readFileSync('app/specific/' + file + '.js', 'utf8'), s);
    vm.runInContext('var GDriveBackupReal = GDriveBackup;', s);
    vm.runInContext(
        definitions('app/specific/Main.js', [
            'Main_removeMissingProps',
            'Main_trimObject',
            'Main_SafeJsonParse',
            'HttpGetSetUserHeader',
            'Main_saved_Trim',
            'Main_saved_UpdateVodProgress'
        ]) +
            definitions('app/specific/Screens.js', [
                'Screens_checkDeleteObj',
                'Screens_addToDelete',
                'Screens_FavoritesSetDefaultObj',
                'Screens_FavoriteToggle'
            ]),
        s
    );
    Object.assign(s, {
        Main_savedLimit: 200,
        DefaultHttpGetTimeout: 20000,
        clientIdHeader: 'Client-ID',
        Bearer_Header: 'Authorization',
        Bearer: 'Bearer ',
        STR_USER_TOKEN_ERROR: 'expired',
        noop_fun: noop,
        Main_values: {},
        FullxmlHttpGet: (url, headers, ok, error, key, checkResult) => s.requests.push({token: headers[1][1], key, checkResult}),
        Main_setItem: (key, value) => (s.stored[key] = value),
        Main_setTimeout: fn => (fn(), 1),
        Main_clearTimeout: noop,
        Main_showWarningDialog: () => s.warnings++,
        Main_SaveValues: noop,
        Main_SaveHistoryItem: noop,
        Main_setHistoryItem: noop,
        Main_history_SetVod_Watched: noop,
        Main_UpdateBlockedHomeScreen: noop,
        Main_saved_VodDuration: () => 0,
        GDriveBackup: noop,
        AddUser_UpdateSidePanel: noop,
        AddUser_UpdateSidePanelDefault: noop,
        OSInterface_UpdateUserId: noop,
        OSInterface_mCheckRefresh: noop,
        AddCode_backup_client_id: 'client',
        Main_OAuth: 'OAuth ',
        Users_init: noop,
        Settings_notification_check_any_enable: () => false,
        Main_values_History_data: {}
    });
    s.AddUser_UsernameArray = users;
    s.AddUser_UsernameArrayRemoved = {};
    for (const item of users) s.Main_values_History_data[item.id] = history({live: [{id: 'l' + item.id, date: 1}]});
    return s;
}

const ids = s => s.AddUser_UsernameArray.map(item => item.id).join();
//The bridge sends the key and the check id back as numbers
const answer = (s, status, request) => s.AddCode_validateTokenSuccess({status: status}, request.key, request.checkResult);

/* 1. Several requests failing at once check, and remove, one account. */
{
    const s = sandbox([user('1', 'old'), user('2', 'good'), user('3', 'good3')]);
    s.AddCode_validateToken(0);
    s.AddCode_validateToken(0);
    s.AddCode_validateToken(0);
    check(s.requests.length === 1, 'one check at a time');
    check(s.requests[0].token === 'Bearer old', 'the main account token is checked');
    answer(s, 401, s.requests[0]);
    answer(s, 401, s.requests[0]);
    check(ids(s) === '2,3', 'only the expired account is removed');
    check(s.warnings === 1, 'the user is told once');
    check(s.Main_values_History_data['1'].live.length === 1, 'the history of an expired account is kept');
    check(s.Main_values_History_data['2'].live.length === 1, 'the history of the others too');
    s.AddUser_SaveUserArray();
    check(!!s.Main_values_History_data['1'], 'and still is after a later save');
    s.AddCode_validateToken(0);
    check(s.requests.length === 2 && s.requests[1].token === 'Bearer good', 'the next account can be checked afterwards');
}

/* 2. A check that got no real answer removes nothing. */
for (const status of [0, 200, 403, 429, 500, 503]) {
    const s = sandbox([user('1', 'good')]);
    s.AddCode_validateToken(0);
    answer(s, status, s.requests[0]);
    check(ids(s) === '1' && s.warnings === 0, 'status ' + status + ' keeps the account');
}

/* 3. The accounts changed while the check was on its way. */
{
    const s = sandbox([user('1', 'old'), user('2', 'good')]);
    s.AddCode_validateToken(0);
    s.AddUser_UsernameArray.reverse();
    answer(s, 401, s.requests[0]);
    check(ids(s) === '2', 'the checked account is removed, not the one now in its place');

    const again = sandbox([user('1', 'old')]);
    again.AddCode_validateToken(0);
    again.AddUser_UsernameArray[0].access_token = 'new';
    answer(again, 401, again.requests[0]);
    check(ids(again) === '1', 'an account that signed in again meanwhile stays');

    const none = sandbox([]);
    none.AddCode_validateToken(0);
    check(!none.requests.length, 'no account, no check');
}

/* 4. A lost answer doesn't block the checks for good. */
{
    const s = sandbox([user('1', 'old')]);
    s.AddCode_validateToken(0);
    s.AddCode_validating.sentAt -= 60000;
    s.AddCode_validateToken(0);
    check(s.requests.length === 2, 'a check without an answer is given up on');
}

/* 5. Removal by the user still forgets everything, and reaches the other devices. */
{
    const s = sandbox([user('1', 'a'), user('2', 'b')]);
    s.AddUser_removeUser(1, true);
    check(!s.Main_values_History_data['2'], 'a removed account loses its history');

    const other = sandbox([user('1', 'a'), user('2', 'b')]);
    other.GDriveSyncBackupsByArray([user('1', 'a')], other.AddUser_UsernameArray, s.AddUser_UsernameArrayRemoved, {}, true);
    check(ids(other) === '1', 'and is removed on the other devices');
}

/* 6. An expired login does neither: other devices keep theirs, the backup doesn't bring the old one back. */
{
    const s = sandbox([user('1', 'a'), user('2', 'expired', 1000)]);
    s.AddUser_removeUser(1, true, true);

    const other = sandbox([user('1', 'a'), user('2', 'newer', 2000)]);
    other.GDriveSyncBackupsByArray([user('1', 'a')], other.AddUser_UsernameArray, s.AddUser_UsernameArrayRemoved, {}, true);
    check(ids(other) === '1,2', 'a newer login on another device stays');

    s.GDriveSyncBackupsByArray([user('2', 'expired', 1000)], s.AddUser_UsernameArray, {}, s.AddUser_UsernameArrayRemoved, true);
    check(ids(s) === '1', 'the expired login does not come back from the backup');
    s.GDriveSyncBackupsByArray([user('2', 'newer', 2000)], s.AddUser_UsernameArray, {}, s.AddUser_UsernameArrayRemoved, true);
    check(ids(s) === '1,2', 'a newer login does');
}

/* 7. Restore after a reinstall: the account already has an empty history. */
const saved = (id, date, updated) => ({id: id, date: date, updated: updated, vodid: 'v' + id, data: Object.assign([], {12: '2026-12-01T00:00:00Z'})});
{
    const s = sandbox([user('1', 'a'), user('2', 'b')]);
    s.GDriveSyncBackups({
        1: history({saved: [saved('s1', 10, 10)], favorites: {42: {date: 5, data: [null, '42']}}}),
        2: history({blocked: {channel: {7: {date: 5}}, game: {}}})
    });
    check(s.Main_values_History_data['1'].saved.length === 1, 'saved streams are restored');
    check(!!s.Main_values_History_data['1'].favorites['42'], 'favorites are restored');
    check(!!s.Main_values_History_data['2'].blocked.channel['7'], 'blocks of a second account are restored');
}

/* 8. A backup made before these had deletion marks, and one without them at all. */
{
    const s = sandbox([user('1', 'a')]);
    s.Main_values_History_data['1'].saved = [saved('s1', 10, 10)];
    s.Main_values_History_data['1'].favorites = {42: {date: 5}};
    s.GDriveSyncBackups({1: history({deleted: {live: {}, vod: {}, clip: {}}})});
    check(s.Main_values_History_data['1'].saved.length === 1 && !!s.Main_values_History_data['1'].favorites['42'], 'an older backup removes nothing');
}

/* 9. A favorite removed here doesn't come back, and is removed on the other device. */
{
    const s = sandbox([user('1', 'a')]);
    const backup = {1: history({favorites: {42: {date: 5}}})};
    s.GDriveSyncBackups(JSON.parse(JSON.stringify(backup)));
    check(s.Screens_FavoriteToggle('42') === false, 'favorite removed');
    s.GDriveSyncBackups(JSON.parse(JSON.stringify(backup)));
    check(!s.Main_values_History_data['1'].favorites['42'], 'a removed favorite stays removed');

    const other = sandbox([user('1', 'a')]);
    other.GDriveSyncBackups(JSON.parse(JSON.stringify(backup)));
    other.GDriveSyncBackups(JSON.parse(JSON.stringify({1: s.Main_values_History_data['1']})));
    check(!other.Main_values_History_data['1'].favorites['42'], 'and is removed on the other device');

    check(s.Screens_FavoriteToggle('42') === true, 'favorite added again');
    check(!s.Main_values_History_data['1'].deleted.favorites['42'], 'without its deletion mark');
}

/* A third device can upload the backup without ever having seen the deleted items. */
{
    const s = sandbox([user('1', 'a')]);
    const local = s.Main_values_History_data['1'];
    let writes = 0;
    s.Main_SaveHistoryItem = () => writes++;
    const remove = date => s.GDriveSyncBackups({1: history({deleted: {favorites: {42: {date}}, saved: {s1: {date}}}})});
    const add = date => s.GDriveSyncBackups({1: history({favorites: {42: {date}}, saved: [saved('s1', 1, date)]})});
    remove(20);
    check(writes === 1, 'deletions alone trigger a history save');
    remove(10);
    add(15);
    check(!local.favorites[42] && !local.saved.length, 'an older backup cannot undo a deletion relayed by another device');
    add(30);
    remove(20);
    check(local.favorites[42].date === 30 && local.saved[0].updated === 30, 'newer additions survive older deletions');
    check(!local.deleted.favorites[42] && !local.deleted.saved.s1, 'stale deletion marks are gone');
}

/* 10. The date of a saved stream is its resume position: going back in it is still the newest change. */
{
    const s = sandbox([user('1', 'a')]);
    const start = new Date('2026-12-01T00:00:00Z').getTime();
    const local = () => s.Main_values_History_data['1'].saved;
    s.AddUser_IsUserSet = () => true;
    s.Main_values_History_data['1'].saved = [saved('s1', start + 9000000, start + 9000000)];
    const backup = JSON.stringify({1: history({saved: [saved('s1', start + 9000000, start + 9000000)]})});

    s.Main_saved_UpdateVodProgress('vs1', 600);
    check(local()[0].date === start + 600000, 'progress moved back');
    s.GDriveSyncBackups(JSON.parse(backup));
    check(local()[0].date === start + 600000, 'the older backup does not undo it');

    s.Main_saved_VodDuration = () => 7200;
    s.Main_saved_UpdateVodProgress('vs1', 7100);
    check(!local().length, 'a finished one is dropped');
    s.GDriveSyncBackups(JSON.parse(backup));
    check(!local().length, 'and does not come back from the backup');
}

/* 11. The merge keeps the saved limit, newest first. */
{
    const s = sandbox([user('1', 'a')]);
    const make = (prefix, from) => Array.from({length: 150}, (unused, i) => saved(prefix + i, from + i, from + i));
    s.Main_values_History_data['1'].saved = make('a', 1000);
    s.GDriveSyncBackups({1: history({saved: make('b', 5000)})});
    const merged = s.Main_values_History_data['1'].saved;
    check(merged.length === 200, 'limited to 200');
    check(merged.filter(item => item.id[0] === 'b').length === 150, 'the oldest are the ones dropped');
}

/* 12. Removing the main account stops the use of its token, also when it was the only one. */
{
    const headers = s => JSON.stringify([s.Play_Headers, s.Main_Bearer_User_Headers, s.Main_OAuth_User_Headers]);
    const s = sandbox([user('1', 'first'), user('2', 'second')]);
    s.HttpGetSetUserHeader();
    check(headers(s).includes('first'), 'requests carry the main account token');
    s.AddUser_removeUser(0);
    check(!headers(s).includes('first') && headers(s).includes('second'), 'the next account takes over');
    s.AddUser_removeUser(0);
    check(!/first|second/.test(headers(s)), 'no token is left without an account');
}

/* Drive: a fake server answers the requests by name, in the order they are sent. */
function drive(answers) {
    const s = sandbox([user('1', 'a')]);
    const store = {Main_values_History_data: '{}', other: 'x'};
    Object.assign(s, {
        localStorage: {
            get length() {
                return Object.keys(store).length;
            },
            key: i => Object.keys(store)[i],
            getItem: key => store[key],
            removeItem: key => delete store[key]
        },
        Blob: function () {
            this.size = 10;
        },
        store: store,
        sent: [],
        timers: [],
        cleared: [],
        texts: {},
        started: 0,
        warned: 0,
        Settings_value: {},
        STR_BACKUP_RESTORE_FAIL: 'restore failed',
        STR_BACKUP_NO_BACKUP_FOUND: 'no backup',
        STR_BR: '',
        STR_CLOSE_THIS: 'close',
        STR_BACKUP_ACCOUNT_DIALOG_CODE_FAIL: 'upload failed',
        STR_BACKUP_ACCOUNT_REFRESH_ERROR: 'refresh failed',
        Main_setItem: (key, value) => (store[key] = value),
        Main_getItemJson: (key, value) => (store[key] ? JSON.parse(store[key]) : value),
        Main_A_includes_B: (a, b) => a.includes(b),
        Main_textContent: (id, text) => (s.texts[id] = text),
        Main_innerHTML: (id, text) => (s.texts[id] = text),
        Main_HideElement: noopTest,
        Settings_Dialog_isVisible: () => true,
        Settings_DialogBackupSync: noopTest,
        Main_ImageLoaderWorker: {postMessage: noopTest},
        Main_PlayMainShowWarning: () => s.warned++,
        Main_started: false,
        Main_initWindows: () => {
            s.Main_started = true;
            s.started++;
        },
        Main_setTimeout: (fn, time) => s.timers.push({fn, time}),
        Main_clearTimeout: id => s.cleared.push(id),
        FullxmlHttpGet: (url, header, ok, error, key, checkResult, method, body) => {
            const name =
                method === 'PATCH'
                    ? 'update'
                    : url === s.GDriveUploadNewUrl
                      ? 'create'
                      : url.includes('alt=media')
                        ? 'download'
                        : url === s.GDriveToken
                          ? 'refresh'
                          : url.includes('files?q=')
                            ? 'find'
                            : 'other';
            s.sent.push({name, body});
            const answer = answers[name] && answers[name].shift();
            if (answer)
                ok({status: answer[0], responseText: typeof answer[1] === 'string' ? answer[1] : JSON.stringify(answer[1] || {})}, key, checkResult);
        }
    });
    for (const name of ['backup_enabled', 'sync_enabled', 'sync_users', 'sync_history', 'sync_settings']) s.Settings_value[name] = {defaultValue: 1};
    s.GDriveBackup = (
        real => skip =>
            real(skip)
    )(vm.runInContext('GDriveBackupReal', s));
    s.GDriveConfig = {accessToken: 'token', refreshToken: 'refresh', fileID: 'file', lastBackupDate: 1000, header: []};
    return s;
}
function noopTest() {}
const names = s => s.sent.map(item => item.name).join();
const remote = date => ({
    GDriveConfig: JSON.stringify({lastBackupDate: date}),
    Main_values_History_data: JSON.stringify({1: history({favorites: {7: {date: 5}}})})
});

/* 13. Only a finished upload moves lastBackupDate. */
{
    const s = drive({
        download: [
            [200, remote(500)],
            [200, remote(2000)]
        ],
        update: [[0], [200, {id: 'file'}]]
    });
    s.GDriveBackupStart();
    check(names(s) === 'download,update', 'the backup is read before it is written');
    check(s.GDriveConfig.lastBackupDate === 1000, 'a failed upload keeps the date of the last backup');
    const saved = s.store.GDriveConfig && JSON.parse(s.store.GDriveConfig);
    check(!saved || saved.lastBackupDate === 1000, 'also in the storage');

    //Meanwhile another device saved a favorite (date 2000)
    s.GDriveBackupStart();
    check(!!s.Main_values_History_data['1'].favorites['7'], 'what another device saved meanwhile is still merged');
    const body = JSON.parse(JSON.parse(s.sent[3].body).GDriveConfig);
    check(body.lastBackupDate > 2000, 'the uploaded content carries its own date');
    check(s.GDriveConfig.lastBackupDate === body.lastBackupDate, 'and it is kept after the upload is done');
}

/* 14. No upload over a backup that could not be read. */
for (const status of [0, 401, 403, 500]) {
    const s = drive({download: [[status]]});
    s.GDriveBackupStart();
    check(names(s) === 'download', 'download status ' + status + ' uploads nothing');
    check(
        s.timers.some(timer => timer.time === 300 * 1000),
        'and is tried again later'
    );
}

for (const body of [
    '{',
    'null',
    '[]',
    '{}',
    {...remote(2000), GDriveConfig: '{'},
    remote('invalid'),
    {...remote(2000), Main_values_History_data: '{'},
    {...remote(2000), AddUser_UsernameArrayNew: '{}'},
    {...remote(2000), AddUser_UsernameArrayRemoved: '[]'}
]) {
    const s = drive({download: [[200, body], [200, remote(2000)]]});
    s.GDriveBackupStart();
    check(names(s) === 'download' && s.GDriveConfig.lastBackupDate === 1000, 'unreadable content prevents an upload even on HTTP 200');
    check(s.timers.some(timer => timer.time === 300 * 1000), 'retry remains scheduled');
    s.GDriveBackupStart();
    check(names(s) === 'download,download,update', 'a readable response allows the next upload');
}

/* 15. A failed lookup is not "there is no backup". */
{
    const none = {files: []};
    for (const answer of [[0], [500], [200, '<html>']]) {
        for (const start of ['GDriveBackupGetFileInfo', 'GDriveGetFileInfo', 'GDriveBackupAndSyncGetFileInfo']) {
            const s = drive({find: [answer]});
            s.GDriveConfig.fileID = null;
            s[start]();
            check(names(s) === 'find', start + ' creates no second backup after ' + answer[0]);
            if (start === 'GDriveGetFileInfo') check(s.started === 1, 'and the app starts');
            if (start === 'GDriveBackupAndSyncGetFileInfo') check(s.texts.backup_body === 'restore failed', 'and the user is told');
        }
    }
    const s = drive({find: [[200, none]], create: [[200, {id: 'new'}]]});
    s.GDriveConfig.fileID = null;
    s.GDriveBackupGetFileInfo();
    check(names(s) === 'find,create' && s.GDriveConfig.fileID === 'new', 'the first backup is still created');
    check(s.GDriveConfig.lastBackupDate > 1000, 'with its date');
}

/* 16. A token refresh that failed is tried again, unless the access was revoked. */
{
    const s = drive({refresh: [[0], [503], [200, {access_token: 'new', expires_in: 3600}]]});
    s.GDriveDeviceRefresh();
    check(s.timers.length === 1 && s.timers[0].time === 60 * 1000 && s.timers[0].fn === s.GDriveDeviceRefresh, 'tried again in a minute');
    s.timers[0].fn();
    s.timers[1].fn();
    check(s.GDriveConfig.accessToken === 'new', 'the new token is used');
    check(s.timers[2].time === 3540 * 1000 && s.warned === 0, 'back to the normal refresh, without a warning');

    const start = drive({refresh: [[0]]});
    start.GDriveValidateTokenRefreshAccessToken();
    check(start.started === 1 && start.timers[0].fn === start.GDriveDeviceRefresh, 'a failure at startup too, and the app starts');

    const revoked = drive({refresh: [[400]]});
    revoked.GDriveDeviceRefresh();
    check(!revoked.timers.length && revoked.warned === 1, 'a revoked access warns and stops');

    const gone = drive({refresh: [[200, {access_token: 'new', expires_in: 3600}]]});
    gone.GDriveExpiresId = 77;
    gone.GDriveClean();
    check(gone.cleared.includes(77), 'disconnecting stops the refresh timer');
    gone.GDriveDeviceRefresh();
    check(!gone.GDriveConfig.accessToken, 'a late answer does not connect it again');
}

/* 17. A backup that is gone in an unexpected way doesn't stop the app from starting. */
{
    const s = drive({download: [[404, '<html>']]});
    s.GDriveGetBackupFile();
    check(s.started === 1, 'the app starts');
}

console.log(checks + ' account and backup checks passed');
