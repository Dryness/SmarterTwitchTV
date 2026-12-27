/*
 * Copyright (c) 2017- Felipe de Leon <fglfgl27@gmail.com>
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

function GDriveBackupTimeout() {
    GDriveBackupTimeoutID = Main_setTimeout(GDriveBackup, 300 * 1000, GDriveBackupTimeoutID);
}

function GDriveBackup(skipAsync) {
    if (!Settings_value.backup_enabled.defaultValue) {
        return;
    }

    GDriveBackupAsyncID = Main_setTimeout(GDriveBackupStart, skipAsync ? 0 : 5000, GDriveBackupAsyncID);
}

function GDriveBackupStart() {
    if (!GDriveConfig.accessToken || !GDriveCanDoBackup()) {
        return;
    }

    if (!GDriveConfig.fileID) {
        GDriveBackupGetFileInfo();
    } else {
        if (GDriveSyncEnabled()) {
            GDriveDownloadBackupFile(GDriveDownloadBackupFileSuccess, noop_fun, 0, 0);
        } else {
            GDriveUpdateFile();
        }
    }

    GDriveBackupTimeout();
}

function GDriveDownloadBackupFileSuccess(obj) {
    //if has backup sync first
    if (obj.status === 200) {
        if (!GDriveDownloadBackupFileSuccessSync(obj)) return;
    } else if (obj.status === 404) {
        var data = Main_SafeJsonParse(obj.responseText, null);

        if (data && data.error && data.error.message && Main_A_includes_B(data.error.message, 'File not found')) {
            GDriveConfig.fileID = null;

            GDriveSaveConfig();
            GDriveBackupStart();

            console.log('GDriveDownloadBackupFileSuccess', data.error.message);
        }

        return;
    } else {
        //What is in the backup is unknown, uploading now could overwrite the changes of another device.
        //GDriveBackupTimeout tries again later
        console.log('GDriveDownloadBackupFileSuccess fail', obj.status);

        return;
    }

    GDriveUpdateFile();
}

function GDriveUpdateFile() {
    GDriveUpdateFileRequest(GDriveUpFileSuccess, noop_fun);
}

function GDriveUpFileSuccess(obj, date) {
    if (obj.status === 200) {
        GDriveUpFileSuccessSave(obj, date);
    } else if (obj.status === 404) {
        var data = Main_SafeJsonParse(obj.responseText, null);

        if (data && data.error && data.error.message && Main_A_includes_B(data.error.message, 'File not found')) {
            console.log('GDriveUpFileSuccess', data.error.message);

            GDriveConfig.fileID = null;

            GDriveSaveConfig();
            GDriveBackupStart();

            console.log('GDriveDownloadBackupFileSuccess', data.error.message);
        }
    } else {
        Main_textContent('backup_body', STR_BACKUP_ACCOUNT_DIALOG_CODE_FAIL);
    }
}

function GDriveDownloadBackupFileSuccessSync(obj) {
    //An HTTP 200 can still contain an unreadable backup. Check the serialized storage
    //items before merging, since the restore helpers fall back to empty collections.
    var backupObj = Main_SafeJsonParse(obj.responseText, null),
        config = backupObj && Main_SafeJsonParse(backupObj[GDriveConfigItemName], null),
        date = config && config.lastBackupDate,
        keys = [Main_values_History_data_ItemName, AddUser_UserArrayItemName, AddUser_UsernameArrayRemovedItemName],
        item,
        i;

    if (typeof date !== 'number' || !isFinite(date) || date <= 0) return false;

    for (i = 0; i < keys.length; i++) {
        if (backupObj[keys[i]] === undefined) continue;
        item = Main_SafeJsonParse(backupObj[keys[i]], null);
        if (!item || typeof item !== 'object' || Array.isArray(item) !== (keys[i] === AddUser_UserArrayItemName)) return false;
    }

    //A readable backup that was already merged is safe to update.
    if (!GDriveNeedsSync(date)) return true;

    var syncEnabled = Settings_value.sync_enabled.defaultValue,
        doUser = syncEnabled && Settings_value.sync_users.defaultValue,
        doHistory = syncEnabled && Settings_value.sync_history.defaultValue,
        //do not sync settings as it will overwrite the changes
        //we only sync setting on first app start at GDriveGetBackupFileSuccess()
        doSetting = false;

    if (AddUser_UserIsSet()) {
        GDriveSyncFromBackup(backupObj, doUser, doHistory, doSetting);
    } else {
        //we have no users update the storage items directly
        GDriveRestoreFromBackup(backupObj, doUser, doHistory, doSetting);
        //after make sure to restore users and update the header
        AddUser_RestoreUsers(true);
        Play_SetUserHeader();
    }

    return true;
}

function GDriveBackupGetFileInfo() {
    GDriveGetFileByName(GDriveBackupGetFileInfoSuccess, noop_fun, 0, 0);
}

function GDriveBackupGetFileInfoSuccess(obj) {
    if (!GDriveSaveFileInfo(obj)) {
        //GDriveBackupTimeout tries again later
        console.log('GDriveBackupGetFileInfoSuccess fail', obj.responseText);

        return;
    }

    if (GDriveConfig.fileID) {
        GDriveBackup();
    } else {
        GDriveUploadFile(GDriveBackupFileSuccess, noop_fun);
    }
}

function GDriveBackupFileSuccess(obj, date) {
    if (obj.status === 200) {
        GDriveUpFileSuccessSave(obj, date);
    } else {
        console.log('GDriveBackupFileSuccess fail', obj.responseText);
    }
}
