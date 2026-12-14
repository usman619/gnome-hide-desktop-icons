import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// Ubuntu draws the desktop icons with the Desktop Icons NG (DING) extension.
// Turning DING off removes the icons; turning it on brings them back. The
// files themselves are never touched.
const DING_UUID = 'ding@rastersoft.com';
const ENABLED_KEY = 'enabled-extensions';
const DISABLED_KEY = 'disabled-extensions';
const DISABLE_USER_KEY = 'disable-user-extensions';

// Mirrors GNOME Shell's own _getEnabledExtensions() precedence so the switch
// stays accurate even while DING is still asynchronously initializing.
function iconsAreHidden() {
    if (!Main.extensionManager.lookup(DING_UUID))
        return false;

    if (global.settings.get_strv(DISABLED_KEY).includes(DING_UUID))
        return true;

    if (Main.extensionManager.isModeExtension(DING_UUID))
        return false;

    if (global.settings.get_boolean(DISABLE_USER_KEY))
        return true;

    return !global.settings.get_strv(ENABLED_KEY).includes(DING_UUID);
}

function setIconsHidden(hidden) {
    if (!Main.extensionManager.lookup(DING_UUID))
        return;

    // GNOME Shell 45's enableExtension() writes disabled-extensions and then
    // enabled-extensions back to back. For a session-mode extension like
    // Ubuntu's DING, the first write already triggers an async init/enable, and
    // the second fires _onEnabledExtensionsChanged() concurrently before that
    // import finishes — creating two DING instances, causing infinite recursion
    // in DING's GnomeShellOverride, and leaving an orphaned ding.js process
    // that disable() can never kill.
    //
    // Mode extensions are already enabled by the session mode, so toggling only
    // disabled-extensions (and keeping DING out of enabled-extensions) fires a
    // single clean state transition.
    if (Main.extensionManager.isModeExtension(DING_UUID)) {
        const enabled = global.settings.get_strv(ENABLED_KEY);
        if (enabled.includes(DING_UUID)) {
            global.settings.set_strv(
                ENABLED_KEY,
                enabled.filter(u => u !== DING_UUID)
            );
        }

        const disabled = global.settings.get_strv(DISABLED_KEY);
        if (hidden && !disabled.includes(DING_UUID)) {
            global.settings.set_strv(DISABLED_KEY, [...disabled, DING_UUID]);
        } else if (!hidden && disabled.includes(DING_UUID)) {
            global.settings.set_strv(
                DISABLED_KEY,
                disabled.filter(u => u !== DING_UUID)
            );
        }
        return;
    }

    if (hidden)
        Main.extensionManager.disableExtension(DING_UUID);
    else
        Main.extensionManager.enableExtension(DING_UUID);
}

const Indicator = GObject.registerClass({
    Signals: {'hide-requested': {param_types: [GObject.TYPE_BOOLEAN]}},
}, class Indicator extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Hide Desktop Icons');

        this._icon = new St.Icon({style_class: 'system-status-icon'});
        this.add_child(this._icon);

        this._switch = new PopupMenu.PopupSwitchMenuItem('Hide desktop icons', false);
        this._switch.connect('toggled',
            (item, state) => this.emit('hide-requested', state));
        this.menu.addMenuItem(this._switch);

        global.settings.connectObject(
            `changed::${DISABLED_KEY}`, () => this._sync(),
            `changed::${ENABLED_KEY}`, () => this._sync(),
            `changed::${DISABLE_USER_KEY}`, () => this._sync(),
            this);
        Main.extensionManager.connectObject(
            'extension-state-changed', (_mgr, ext) => {
                if (ext?.uuid === DING_UUID)
                    this._sync();
            }, this);
        this._sync();
    }

    _sync() {
        const hidden = iconsAreHidden();
        this._icon.icon_name = hidden ? 'view-conceal-symbolic' : 'view-reveal-symbolic';
        this._switch.setToggleState(hidden);
        this._switch.setSensitive(!!Main.extensionManager.lookup(DING_UUID));
    }

    destroy() {
        global.settings.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        super.destroy();
    }
});

export default class HideDesktopExtension extends Extension {
    enable() {
        if (this._restoreId) {
            GLib.source_remove(this._restoreId);
            this._restoreId = 0;
        }
        this._toggleId = 0;
        this._inFlightTimeoutId = 0;
        this._inFlight = false;
        this._queuedHidden = null;

        this._indicator = new Indicator();
        this._hideRequestedId = this._indicator.connect('hide-requested',
            (indicator, hidden) => this._queueToggle(hidden));
        Main.extensionManager.connectObject(
            'extension-state-changed', (_mgr, ext) => this._onDingStateChanged(ext),
            this);
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        if (this._toggleId) {
            GLib.source_remove(this._toggleId);
            this._toggleId = 0;
        }
        if (this._inFlightTimeoutId) {
            GLib.source_remove(this._inFlightTimeoutId);
            this._inFlightTimeoutId = 0;
        }
        this._inFlight = false;
        this._queuedHidden = null;

        Main.extensionManager.disconnectObject(this);
        this._indicator.disconnect(this._hideRequestedId);
        this._hideRequestedId = 0;
        this._indicator.destroy();
        this._indicator = null;

        // disable() also runs on screen lock and when GNOME Shell reloads
        // extensions, including after we turn DING off. Only bring the icons
        // back if the user has actually switched this extension off.
        if (this._isSwitchedOff() && iconsAreHidden()) {
            // Wait until GNOME Shell has finished disabling this extension.
            this._restoreId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._restoreId = 0;
                setIconsHidden(false);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    // Turning DING off can make GNOME Shell restart this extension, so let the
    // menu finish handling the click first. If a DING transition is already in
    // flight (e.g. async first-time import), coalesce rapid clicks until it
    // settles so GNOME Shell never runs two overlapping transitions.
    _queueToggle(hidden) {
        if (this._inFlight) {
            this._queuedHidden = hidden;
            return;
        }

        if (this._toggleId)
            GLib.source_remove(this._toggleId);

        this._toggleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._toggleId = 0;
            if (hidden === iconsAreHidden()) {
                this._indicator?._sync();
                return GLib.SOURCE_REMOVE;
            }

            this._inFlight = true;
            this._inFlightTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                this._inFlightTimeoutId = 0;
                this._finishTransition();
                return GLib.SOURCE_REMOVE;
            });

            // Note: hiding DING may synchronously rebase (disable + re-enable)
            // this extension, which cleans up _inFlightTimeoutId above. Do not
            // schedule anything after this call.
            setIconsHidden(hidden);
            return GLib.SOURCE_REMOVE;
        });
    }

    _onDingStateChanged(ext) {
        if (!this._inFlight || ext?.uuid !== DING_UUID)
            return;
        if (ext.state === ExtensionState.ENABLING ||
            ext.state === ExtensionState.DISABLING ||
            ext.state === ExtensionState.INITIALIZED)
            return;
        this._finishTransition();
    }

    _finishTransition() {
        if (this._inFlightTimeoutId) {
            GLib.source_remove(this._inFlightTimeoutId);
            this._inFlightTimeoutId = 0;
        }
        this._inFlight = false;
        this._indicator?._sync();

        if (this._queuedHidden !== null) {
            const nextHidden = this._queuedHidden;
            this._queuedHidden = null;
            if (nextHidden !== iconsAreHidden())
                this._queueToggle(nextHidden);
        }
    }

    _isSwitchedOff() {
        return !global.settings.get_strv(ENABLED_KEY).includes(this.uuid) ||
            global.settings.get_strv(DISABLED_KEY).includes(this.uuid) ||
            global.settings.get_boolean(DISABLE_USER_KEY);
    }
}