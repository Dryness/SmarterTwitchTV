/* Shared stand-ins for the poll and prediction harnesses: a small DOM, a fake clock, the event socket and the requests,
 * around the real PlayVotes and PlayerUI code. Message shapes are from real ones (2026-12-15). */
const fs = require('fs'),
    vm = require('vm'),
    UglifyJS = require('uglify-js');

const built = process.argv.includes('--built'),
    OWN = /^Play(Votes\w*|erUI)_/;

//The modules' own definitions, from the source files or from the generated bundle
function moduleCode() {
    if (!built) {
        return fs
            .readdirSync('app/specific')
            .filter(file => /^PlayVotes\w*\.js$|^PlayerUI\.js$/.test(file))
            .map(file => fs.readFileSync('app/specific/' + file, 'utf8'))
            .join('\n');
    }

    const parts = [];
    UglifyJS.parse(fs.readFileSync('release/githubio/js/main_uncompressed.js', 'utf8')).walk(
        new UglifyJS.TreeWalker(node => {
            if (node instanceof UglifyJS.AST_Defun && OWN.test(node.name.name)) parts.push(node.print_to_string());
            if (node instanceof UglifyJS.AST_Var) {
                const own = node.definitions.filter(def => OWN.test(def.name.name));
                if (own.length) parts.push(new UglifyJS.AST_Var({definitions: own}).print_to_string());
            }
        })
    );

    return parts.join('\n');
}

const code = moduleCode();

//Enough DOM for the bar and the drawer: ids, children, classes and text
function makeDom() {
    const roots = {},
        dom = {focused: null};

    dom.make = id => {
        const node = {
            id: id || '',
            children: [],
            attributes: {},
            style: {},
            className: '',
            offsetTop: 0,
            offsetHeight: 0,
            scrollTop: 0,
            clientHeight: 0,
            scrollHeight: 0,
            text: '',
            get textContent() {
                return this.text + this.children.map(child => child.textContent).join('');
            },
            set textContent(text) {
                this.children = [];
                this.text = String(text);
            },
            get firstChild() {
                return this.children[0] || null;
            },
            appendChild(child) {
                this.children.push(child);
                return child;
            },
            setAttribute(name, value) {
                this.attributes[name] = value;
            },
            removeAttribute(name) {
                delete this.attributes[name];
            },
            focus() {
                dom.focused = this;
            },
            all() {
                return this.children.reduce((list, child) => list.concat(child, child.all()), []);
            },
            querySelectorAll(selector) {
                return this.all().filter(child => child.className.split(' ').includes(selector.slice(1)));
            },
            querySelector(selector) {
                return this.querySelectorAll(selector)[0] || null;
            }
        };
        node.classList = {
            add: name => {
                if (!node.className.split(' ').includes(name)) node.className = (node.className + ' ' + name).trim();
            },
            remove: name => {
                node.className = node.className
                    .split(' ')
                    .filter(item => item !== name)
                    .join(' ');
            },
            contains: name => node.className.split(' ').includes(name)
        };
        return node;
    };

    dom.get = id => {
        if (roots[id]) return roots[id];
        for (const key of Object.keys(roots)) {
            const hit = roots[key].all().find(child => child.id === id);
            if (hit) return hit;
        }
        //Rows and bar buttons only exist once they are drawn
        if (/^player-ui-(vote|bar|row|quality)-\d+$/.test(id)) return null;
        return (roots[id] = dom.make(id));
    };

    return dom;
}

function makeWorld(options) {
    options = options || {};

    const dom = makeDom(),
        sockets = [],
        http = [],
        timers = new Map(),
        listeners = [],
        world = {dom, sockets, http, timers, now: Date.parse('2026-12-16T01:00:00.000Z'), latencyAsked: 0};
    let serial = 0;

    class FakeSocket {
        constructor(url) {
            this.url = url;
            this.sent = [];
            this.closed = false;
            sockets.push(this);
        }
        send(text) {
            this.sent.push(JSON.parse(text));
        }
        close() {
            this.closed = true;
            if (this.onclose) this.onclose();
        }
        message(object) {
            if (this.onmessage) this.onmessage({data: JSON.stringify(object)});
        }
    }

    class FakeDate extends Date {
        constructor(...args) {
            if (args.length) super(...args);
            else super(world.now);
        }
    }

    function addTimer(fn, delay, every) {
        timers.set(++serial, {fn, due: world.now + (delay || 0), every});
        return serial;
    }

    const s = {
        console,
        WebSocket: FakeSocket,
        Date: FakeDate,
        document: {createElement: () => dom.make('')},
        window: {devicePixelRatio: 2, addEventListener: (type, fn) => listeners.push({type, fn})},
        noop_fun: () => {},
        Main_Log: () => {},
        Settings_Obj_default: key => Object.assign({player_predictions: 1, player_polls: 1}, options.settings)[key] || 0,
        AddCode_backup_client_id: 'client-id',
        AddCode_validateToken: () => {
            world.validated = true;
        },
        AddUser_UserHasToken: () => options.signedIn !== false,
        AddUser_UsernameArray: [{id: '42', access_token: 'token'}],
        Main_OAuth_User_Headers: [['Client-ID', 'client-id']],
        PlayClip_BaseUrl: 'https://gql.twitch.tv/gql',
        FullxmlHttpGet: (url, headers, success, error, key, checkResult, method, body) =>
            http.push({url, success, key, checkResult, method, body: JSON.parse(body)}),
        Play_isOn: true,
        PlayVod_isOn: false,
        PlayClip_isOn: false,
        Play_MultiEnable: false,
        PlayExtra_PicturePicture: false,
        Play_data: {data: ['', 'Streamer', '', '', '', '', 'streamer', 'bc', false, null, null, '', '', 0, '111'], qualityPlaying: 'Auto'},
        ChatLive_Latency: [],
        OSInterface_getLatency: () => world.latencyAsked++,
        screen: {height: 540},
        Play_AdHeld: {},
        Play_isFullScreen: true,
        Play_FullScreenSize: 3,
        Play_FullScreenPosition: 1,
        Play_chat_container: {style: {}},
        Play_isChatShown: () => Boolean(options.chat),
        Main_A_equals_B: (a, b) => a === b,
        Main_A_includes_B: (a, b) => String(a).includes(b),
        Main_formatNumber: value => (value ? String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : value),
        Main_formatCompactViewers: value => (value < 1000 ? String(value) : Math.round(value / 100) / 10 + 'K'),
        Play_timeMs: ms => {
            const seconds = Math.max(0, Math.trunc(ms / 1000));
            return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
        },
        Main_setTimeout: (fn, delay, id) => {
            timers.delete(id);
            return addTimer(fn, delay);
        },
        Main_clearTimeout: id => timers.delete(id),
        Main_setInterval: (fn, delay, id) => {
            timers.delete(id);
            return addTimer(fn, delay, delay);
        },
        Main_clearInterval: id => timers.delete(id),
        Main_getElementById: dom.get,
        Main_textContent: (id, text) => {
            dom.get(id).textContent = text;
        },
        Main_textContentWithEle: (node, text) => {
            node.textContent = text;
        },
        Main_innerHTML: (id, text) => {
            dom.get(id).textContent = text;
        },
        Main_emptyWithEle: node => {
            node.textContent = '';
        },
        Main_AddClass: (id, name) => dom.get(id).classList.add(name),
        Main_RemoveClass: (id, name) => dom.get(id).classList.remove(name),
        Main_RemoveClassWithEle: (node, name) => node.classList.remove(name),
        Main_ShowElement: () => {},
        Main_HideElement: () => {},
        Main_addEventListener: () => {},
        Main_removeEventListener: () => {},
        Main_isScene2DocVisible: () => true,
        Navigation_KeyHintHtml: text => text,
        Navigation_Button: (parent, id, label, callback) => {
            const button = dom.make(id),
                span = dom.make('');
            button.className = 'navigation-button';
            span.textContent = label;
            button.appendChild(span);
            button.onclick = callback;
            return parent.appendChild(button);
        },
        UIFocus_Push: () => true,
        UIFocus_Pop: () => null,
        UIFocus_DomRelease: () => false,
        Play_info_div: dom.make('info'),
        Play_controls: {},
        Play_clearHidePanel: () => {},
        Play_hidePanelFull: () => {},
        Play_LiveSeekBarHidden: () => false,
        Play_qualityReset: () => {},
        Play_ResetSpeed: () => {},
        Play_ResetLowlatency: () => {},
        Play_StayDialogVisible: () => false,
        OSInterface_PlayPauseChange: () => {},
        KEY_ENTER: 13,
        KEY_LEFT: 37,
        KEY_UP: 38,
        KEY_RIGHT: 39,
        KEY_DOWN: 40,
        KEY_RETURN: 27,
        KEY_KEYBOARD_BACKSPACE: 8,
        KEY_0: 48,
        KEY_9: 57,
        KEY_NUMPAD_0: 96,
        KEY_NUMPAD_9: 105,
        STR_NUMBER_SEPARATOR: ',',
        STR_UI: {
            separator: ' · ',
            decimalSeparator: '.',
            chat: 'Chat',
            quality: 'Quality',
            layout: 'Layout',
            more: 'More',
            channels: 'Channels',
            pause: 'Pause',
            play: 'Play',
            unavailable: 'Not available'
        }
    };

    //The real English strings, so a placeholder the code does not fill shows
    fs.readFileSync('app/languages/en_US.js', 'utf8').replace(/(STR_VOTES_\w+) =\s*(?:'([^']*)'|"([^"]*)")/g, (match, name, single, double) => {
        s[name] = single === undefined ? double : single;
        return match;
    });
    for (const name of new Set(code.match(/\bSTR_[A-Z_0-9]+\b/g))) if (!(name in s)) s[name] = name;
    for (const name of new Set(code.match(/\bPlay_controls[A-Z]\w*|\bPlay_MultiStream\b/g))) s[name] = 900 + ++serial;

    vm.createContext(s);
    vm.runInContext(code, s);

    world.s = s;
    //Runs what falls due in the next ms milliseconds, in order
    world.advance = ms => {
        const end = world.now + ms;
        for (;;) {
            let next = null;
            timers.forEach((timer, id) => {
                if (timer.due <= end && (!next || timer.due < next.timer.due)) next = {id, timer};
            });
            if (!next) break;
            world.now = Math.max(world.now, next.timer.due);
            if (next.timer.every) next.timer.due += next.timer.every;
            else timers.delete(next.id);
            next.timer.fn();
        }
        world.now = end;
    };
    //Time passing with the connection alive
    world.keepAlive = ms => {
        for (let left = ms; left > 0; left -= 15000) {
            world.advance(Math.min(left, 15000));
            world.socket().message({type: 'keepalive'});
        }
    };
    //A key as the TV sends it: the repeats of a held key are more key downs, not marked as repeats
    world.keyDown = name => {
        const event = {type: 'keydown', keyCode: s['KEY_' + name], repeat: false};
        listeners.filter(item => item.type === 'keydown').forEach(item => item.fn(event));
        s.PlayerUI_Handle(event, false);
    };
    world.keyUp = name => listeners.filter(item => item.type === 'keyup').forEach(item => item.fn({type: 'keyup', keyCode: s['KEY_' + name]}));
    world.press = name => {
        world.keyDown(name);
        world.keyUp(name);
    };
    world.hold = (name, ms) => {
        for (let held = 0; held <= ms; held += held ? 50 : 400) {
            world.keyDown(name);
            world.advance(held ? 50 : 400);
        }
        world.keyUp(name);
    };
    world.socket = () => sockets[sockets.length - 1];
    //The server's time format, with its nanoseconds
    world.stamp = offset => new Date(world.now + (offset || 0)).toISOString().replace('Z', '123456Z');
    world.push = (data, offset) =>
        world.socket().message({type: 'notification', notification: {pubsub: JSON.stringify({data})}, timestamp: world.stamp(offset)});
    world.reply = (status, object) => {
        const call = http[http.length - 1];
        call.success({status, responseText: JSON.stringify(object)}, call.key, call.checkResult);
    };
    world.answer = user => world.reply(200, {data: {user}});
    world.start = user => {
        s.PlayVotes_SetChannel('111');
        world.socket().message({type: 'welcome', welcome: {keepaliveSec: 15}});
        world.socket().message({type: 'subscribeResponse', subscribeResponse: {result: 'ok'}, timestamp: world.stamp()});
        world.answer(user || emptyUser());
        return world;
    };
    world.bar = () => s.PlayerUI_State.frames[0].entries.join();
    world.text = id => dom.get(id).textContent;
    world.countdown = type => world.text('player-votes-countdown-' + type);
    world.row = index => {
        const row = dom.get('player-ui-vote-' + index);
        return row
            ? ['share', 'title', 'detail']
                  .map(part => row.querySelector('.player-ui-vote-' + part))
                  .map(node => (node ? node.textContent : ''))
                  .join(' | ')
            : null;
    };

    return world;
}

function emptyUser(extra) {
    return {
        id: '111',
        viewablePoll: null,
        channel: Object.assign({self: {communityPoints: {balance: 1250}}, activePredictionEvents: [], lockedPredictionEvents: []}, extra)
    };
}

function prediction(world, extra) {
    return {
        event: Object.assign(
            {
                id: 'p1',
                channel_id: '111',
                created_at: world.stamp(),
                locked_at: null,
                outcomes: [
                    {id: 'o1', color: 'BLUE', title: 'Yes', total_points: 3000, total_users: 12},
                    {id: 'o2', color: 'PINK', title: 'No', total_points: 1000, total_users: 5}
                ],
                prediction_window_seconds: 120,
                status: 'ACTIVE',
                title: 'Will it $& work?',
                winning_outcome_id: null
            },
            extra
        )
    };
}

function poll(extra) {
    return {
        poll: Object.assign(
            {
                poll_id: 'v1',
                owned_by: '111',
                title: 'Next game?',
                duration_seconds: 60,
                remaining_duration_milliseconds: 60000,
                status: 'ACTIVE',
                choices: [
                    {choice_id: 'c1', title: 'Deadlock', votes: {total: 30}},
                    {choice_id: 'c2', title: 'Overwatch', votes: {total: 10}},
                    {choice_id: 'c3', title: 'Chess', votes: {total: 0}}
                ]
            },
            extra
        )
    };
}

module.exports = {makeWorld, emptyUser, prediction, poll, code};
