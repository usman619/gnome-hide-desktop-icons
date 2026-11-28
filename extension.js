import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// Ubuntu draws the desktop icons with the Desktop Icons NG (DING) extension.
// Turning DING off removes the icons; turning it on brings them back. The
// files themselves are never touched.
const DING_UUID = 'ding@rastersoft.com';
const DISABLED_KEY = 'disabled-extensions';

// GNOME Shell saves this list, so the choice survives logout and reboot.
function iconsAreHidden() {
    return global.settings.get_strv(DISABLED_KEY).includes(DING_UUID);
}

function setIconsHidden(hidden) {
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
            `changed::${DISABLED_KEY}`, () => this._sync(), this);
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
        super.destroy();
    }
});

export default class HideDesktopExtension extends Extension {
    enable() {
        this._toggleId = 0;
        this._indicator = new Indicator();
        this._indicator.connect('hide-requested',
            (indicator, hidden) => this._queueToggle(hidden));
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        if (this._toggleId) {
            GLib.source_remove(this._toggleId);
            this._toggleId = 0;
        }
        this._indicator.destroy();
        this._indicator = null;

        // disable() also runs on screen lock and when GNOME Shell reloads
        // extensions, including after we turn DING off. Only bring the icons
        // back if the user has actually switched this extension off.
        if (this._isSwitchedOff() && iconsAreHidden()) {
            // Wait until GNOME Shell has finished disabling this extension.
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                setIconsHidden(false);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    // Turning DING off can make GNOME Shell restart this extension, so let the
    // menu finish handling the click first.
    _queueToggle(hidden) {
        if (this._toggleId)
            GLib.source_remove(this._toggleId);

        this._toggleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._toggleId = 0;
            setIconsHidden(hidden);
            return GLib.SOURCE_REMOVE;
        });
    }

    _isSwitchedOff() {
        return !global.settings.get_strv('enabled-extensions').includes(this.uuid) ||
            global.settings.get_strv(DISABLED_KEY).includes(this.uuid) ||
            global.settings.get_boolean('disable-user-extensions');
    }
}
