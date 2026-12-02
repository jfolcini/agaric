#!/usr/bin/env python3.12
# Runs window.__bench.suite() in a real WebKitGTK WebView (the engine Tauri
# uses on Linux) and prints the result as JSON.
# Usage: DISPLAY=:99 python3.12 bench/run-webkitgtk.py <url> [js-body]
# js-body runs after the bench is installed and must return a JSON string.
import json
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

WAIT = "await new Promise((r) => { const w = () => (window.__bench ? r() : setTimeout(w, 50)); w() })\n"
SCRIPT = WAIT + (sys.argv[2] if len(sys.argv) > 2 else "return JSON.stringify(await window.__bench.suite(3000))")

result = {}
win = Gtk.Window()
win.set_default_size(1440, 900)
view = WebKit2.WebView()
win.add(view)
win.show_all()


def done(v, res, _data):
    try:
        result["data"] = json.loads(v.call_async_javascript_function_finish(res).to_string())
    except Exception as e:  # noqa: BLE001
        result["error"] = str(e)
    Gtk.main_quit()


def on_load(v, event):
    if event == WebKit2.LoadEvent.FINISHED:
        v.call_async_javascript_function(SCRIPT, -1, None, None, None, None, done, None)


def on_timeout():
    result["error"] = "timeout"
    Gtk.main_quit()
    return False


view.connect("load-changed", on_load)
view.load_uri(sys.argv[1])
GLib.timeout_add_seconds(240, on_timeout)
Gtk.main()
print(json.dumps(result))
