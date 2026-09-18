#!/usr/bin/env python3
"""Semitransparent always-on-top HTML overlay. GTK3 + WebKitGTK, both already
on the box -- no server, no Electron, no new dependency.

Transparency is real per-pixel alpha: the WebView paints onto an RGBA window, so
the CSS backdrop-filter blurs whatever is behind it. Wayland has no keep-above
protocol for ordinary windows, so the pinning is KWin's job -- see PIN below.

    python3 overlay.py            # the redstoner UI
    python3 overlay.py foo.html   # any local page

ponytail: no CLI flags for size/page-zoom. Resize the window; KWin remembers it.
"""
import os
import sys

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

PIN = """\
KWin rule (once): Alt+F3 on this window -> More Actions -> Configure Special
Window Settings -> add "Keep above other windows: Force: Yes". Matches on window
class `redstoner`. Fullscreen apps still cover it -- run Minecraft borderless."""

GLib.set_prgname("redstoner")            # Wayland app_id, what KWin rules match
GLib.set_application_name("redstoner")

# realpath, not abspath: launched through the symlink in ~/.local/bin, abspath
# would look for the page next to the symlink instead of next to this file.
page = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
    os.path.dirname(os.path.realpath(__file__)), "redstoner.html")

win = Gtk.Window(title="redstoner")
win.set_default_size(920, 780)
win.set_app_paintable(True)
if visual := win.get_screen().get_rgba_visual():
    win.set_visual(visual)
win.connect("destroy", Gtk.main_quit)
win.connect("key-press-event",
            lambda _w, e: Gtk.main_quit() if e.keyval == Gdk.KEY_Escape else None)

view = WebKit2.WebView()
view.set_background_color(Gdk.RGBA(0, 0, 0, 0))
view.load_uri(GLib.filename_to_uri(page, None))
win.add(view)
win.show_all()

if "--pin" in sys.argv:
    print(PIN)
Gtk.main()
