# Hide Desktop Icons

A GNOME Shell 45 extension for Ubuntu 23.10. It adds an eye icon to the top
right of the panel with a **Hide desktop icons** switch. Your files are not
moved or changed.

## Install

From this folder:

```sh
mkdir -p ~/.local/share/gnome-shell/extensions
ln -sfn "$PWD/hide-desktop@local" ~/.local/share/gnome-shell/extensions/hide-desktop@local
```

The symlink means GNOME Shell always loads the code in this folder. (A copy
goes stale: changes made here are not seen until you copy again.) After editing
the code, restart GNOME Shell to load the new version.

Restart GNOME Shell so it finds the extension. On X11, press `Alt`+`F2`, type
`r` and press `Enter`. On Wayland, log out and back in. Then run:

```sh
gnome-extensions enable hide-desktop@local
```

## How it works

Ubuntu draws the desktop icons with the Desktop Icons NG extension
(`ding@rastersoft.com`). The switch turns that extension off and on.

- The choice is remembered after screen lock, logout and reboot.
- The first time you hide the icons, GNOME Shell may briefly reload other
  extensions.
- Disabling this extension brings the icons back.

## If the icons stay hidden

This can happen if you delete or uninstall this extension while the icons are
hidden. Restore them with:

```sh
gnome-extensions enable ding@rastersoft.com
```

## Logs

```sh
journalctl -f -o cat /usr/bin/gnome-shell
```
