import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceAnimation from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const FADE_MS = 400;
const MAX_RESTARTS = 3;

// Скругляет видео в обзоре так же, как GNOME скругляет обычный фон.
const RoundedClip = GObject.registerClass(
class LiveWallpaperRoundedClip extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
            uniform vec2 area;
            uniform vec4 bounds;
            uniform float radius;`, `
            vec2 p = cogl_tex_coord0_in.xy * area;
            vec2 c = bounds.xy + bounds.zw * 0.5;
            vec2 q = abs(p - c) - bounds.zw * 0.5 + vec2(radius);
            float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
            cogl_color_out *= 1.0 - smoothstep(-0.5, 0.5, d / max(fwidth(d), 0.0001));`);
    }
});

// Копия видео внутри одного фона; заполняет его целиком с обрезкой краёв.
const VideoLayer = GObject.registerClass(
class LiveWallpaperLayer extends Clutter.Actor {
    _init(source, backgroundActor, monitor) {
        super._init({clip_to_allocation: true, reactive: false, x_expand: true, y_expand: true});
        this._source = source;
        this._monitor = monitor;
        this._clone = new Clutter.Clone({source});
        this.add_child(this._clone);
        backgroundActor.layout_manager = new Clutter.BinLayout();
        this._content = backgroundActor.content;
        this._content.connectObject('notify::rounded-clip-radius', () => this._syncClip(), this);
        this.connect('destroy', () => this._content.disconnectObject(this));
        this._syncClip();
    }

    _syncClip() {
        const radius = this._content.rounded_clip_radius;
        if (radius <= 0) {
            if (this._effect)
                this._effect.enabled = false;
            return;
        }
        if (!this._effect) {
            this._effect = new RoundedClip();
            this.add_effect(this._effect);
        }
        this._effect.enabled = true;
        const {x, y, width, height, index} = this._monitor;
        const bounds = Main.layoutManager.getWorkAreaForMonitor(index);
        this._effect.set_uniform_float('area', 2, [width, height]);
        this._effect.set_uniform_float('bounds', 4,
            [bounds.x - x, bounds.y - y, bounds.width, bounds.height]);
        this._effect.set_uniform_float('radius', 1, [radius]);
    }

    // Слой подстраивается под фон и сам на его размер не влияет.
    vfunc_get_preferred_width() {
        return [0, 0];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const [w, h] = [box.get_width(), box.get_height()];
        const [sw, sh] = [this._source.width || w, this._source.height || h];
        const scale = Math.max(w / sw, h / sh);
        const child = new Clutter.ActorBox();
        child.set_origin((w - sw * scale) / 2, (h - sh * scale) / 2);
        child.set_size(sw * scale, sh * scale);
        this._clone.allocate(child);
    }
});

export default class LiveWallpaperExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._layers = new Set();
        this._backgrounds = new Map();
        this._restarts = 0;
        this._playing = null;

        const self = this;
        this._injections = new InjectionManager();
        this._injections.overrideMethod(Background.BackgroundManager.prototype,
            '_createBackgroundActor', original => function () {
                const actor = original.call(this);
                self._track(actor, this._monitorIndex);
                return actor;
            });
        this._injections.overrideMethod(WorkspaceAnimation.WorkspaceBackground.prototype,
            '_shouldShowWindow', original => function (window) {
                return window !== self._window && original.call(this, window);
            });
        for (const manager of Main.layoutManager._bgManagers)
            this._track(manager.backgroundActor, manager._monitorIndex);

        this._settings.connectObject(
            'changed::video', () => this._restart(),
            'changed::pause-on-battery', () => this._syncPlaying(), this);
        global.display.connectObject(
            'window-created', (_d, window) => this._onWindowCreated(window),
            'restacked', () => this._syncPlaying(),
            'in-fullscreen-changed', () => this._syncPlaying(), this);
        global.window_manager.connectObject(
            'map', (_wm, actor) => this._onMap(actor),
            'size-changed', () => this._syncPlaying(),
            'minimize', () => this._syncPlaying(),
            'unminimize', () => this._syncPlaying(),
            'destroy', () => this._syncPlaying(),
            'switch-workspace', () => this._syncPlaying(), this);
        Main.overview.connectObject(
            'showing', () => this._syncPlaying(),
            'hidden', () => this._syncPlaying(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._restart(), this);

        this._upower = Gio.DBusProxy.new_for_bus_sync(Gio.BusType.SYSTEM,
            Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower', 'org.freedesktop.UPower', null);
        this._upower.connectObject('g-properties-changed', () => this._syncPlaying(), this);

        // Во время входа не мешаем загрузке рабочего стола.
        if (Main.layoutManager._startingUp)
            Main.layoutManager.connectObject('startup-complete', () => this._start(), this);
        else
            this._start();
    }

    disable() {
        this._injections.clear();
        this._injections = null;
        this._settings.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._upower.disconnectObject(this);
        this._upower = null;
        this._stop();
        for (const [actor, {id}] of this._backgrounds)
            actor.disconnect(id);
        this._backgrounds.clear();
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this._settings = null;
    }

    _start() {
        const video = this._settings.get_string('video');
        const monitor = Main.layoutManager.primaryMonitor;
        if (this._client || !monitor || !GLib.file_test(video, GLib.FileTest.IS_REGULAR))
            return;

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDIN_PIPE});
        // Всё считает встроенная видеокарта: дискретную ради обоев не будим.
        const mesa = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
        if (GLib.file_test(mesa, GLib.FileTest.EXISTS))
            launcher.setenv('__EGL_VENDOR_LIBRARY_FILENAMES', mesa, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.setenv('GDK_DISABLE', 'vulkan', true);
        launcher.setenv('GSK_RENDERER', 'gl', true);
        launcher.setenv('GST_PLUGIN_FEATURE_RANK',
            'vah264dec:MAX,vah265dec:MAX,vavp9dec:MAX,vaav1dec:MAX,nvh264dec:NONE,nvh265dec:NONE,nvvp9dec:NONE,nvav1dec:NONE', true);
        // Иначе VA-API опрашивает и карту NVIDIA.
        if (GLib.file_test('/usr/lib/dri/iHD_drv_video.so', GLib.FileTest.EXISTS))
            launcher.setenv('LIBVA_DRIVER_NAME', 'iHD', true);
        launcher.unsetenv('MANGOHUD');

        try {
            this._client = Meta.WaylandClient.new_subprocess(global.context, launcher,
                ['gjs', '-m', GLib.build_filenamev([this.path, 'renderer.js']),
                    video, `${monitor.width}`, `${monitor.height}`]);
        } catch (e) {
            console.error(`Live Wallpaper: ${e.message}`);
            return;
        }
        const client = this._client;
        const process = client.get_subprocess();
        this._stdin = process.get_stdin_pipe();
        this._playing = null;
        process.wait_async(null, () => {
            if (this._client !== client)
                return;
            // Видео упало: остаётся обычный фон, пробуем ещё несколько раз.
            this._stop();
            if (this._restarts++ < MAX_RESTARTS) {
                this._restartId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2 * this._restarts, () => {
                    this._restartId = 0;
                    this._start();
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                console.error('Live Wallpaper: renderer keeps exiting, giving up');
            }
        });
    }

    _stop() {
        if (this._restartId)
            GLib.source_remove(this._restartId);
        this._restartId = 0;
        for (const layer of [...this._layers])
            layer.destroy();
        this._layers.clear();
        this._window = null;
        this._source?.disconnectObject(this);
        this._source = null;
        const client = this._client;
        this._client = null;
        this._stdin = null;
        client?.get_subprocess().force_exit();
    }

    _restart() {
        this._restarts = 0;
        this._stop();
        this._start();
    }

    _onWindowCreated(window) {
        if (!this._client?.owns_window(window))
            return;
        this._window = window;
        window.set_type(Meta.WindowType.DESKTOP);
        window.hide_from_window_list();
        window.stick();
        window.lower();
    }

    _onMap(actor) {
        if (actor.meta_window !== this._window || !this._window) {
            this._syncPlaying();
            return;
        }
        // Само окно невидимо и не ловит мышь, на экране только его копии в фоне.
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        this._window.move_resize_frame(true, x, y, width, height);
        this._window.lower();
        actor.opacity = 0;
        this._source = actor;
        actor.connectObject('destroy', () => {
            for (const layer of [...this._layers])
                layer.destroy();
            this._source = null;
            this._window = null;
        }, this);
        for (const [background, {monitorIndex}] of this._backgrounds)
            this._addLayer(background, monitorIndex, true);
        this._syncPlaying();
    }

    _track(actor, monitorIndex) {
        const id = actor.connect('destroy', () => this._backgrounds.delete(actor));
        this._backgrounds.set(actor, {id, monitorIndex});
        this._addLayer(actor, monitorIndex, false);
    }

    _addLayer(background, monitorIndex, fade) {
        const monitor = Main.layoutManager.monitors[monitorIndex];
        if (!this._source || !monitor)
            return;
        const layer = new VideoLayer(this._source, background, monitor);
        layer.connect('destroy', () => this._layers.delete(layer));
        this._layers.add(layer);
        background.add_child(layer);
        if (fade) {
            layer.opacity = 0;
            layer.ease({opacity: 255, duration: FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        }
    }

    _desktopVisible() {
        if (Main.overview.visible)
            return true;
        const workspace = global.workspace_manager.get_active_workspace();
        const covered = new Set();
        for (const window of workspace.list_windows()) {
            if (window !== this._window && !window.minimized &&
                window.get_window_type() !== Meta.WindowType.DESKTOP &&
                (window.is_fullscreen() || window.is_maximized()))
                covered.add(window.get_monitor());
        }
        return Main.layoutManager.monitors.some(m => !covered.has(m.index));
    }

    _syncPlaying() {
        if (this._syncId)
            return;
        this._syncId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 150, () => {
            this._syncId = 0;
            const onBattery = this._upower?.get_cached_property('OnBattery')?.deepUnpack() ?? false;
            const play = this._desktopVisible() &&
                !(onBattery && this._settings.get_boolean('pause-on-battery'));
            if (this._stdin && this._source && play !== this._playing) {
                this._playing = play;
                try {
                    this._stdin.write_all(play ? 'play\n' : 'pause\n', null);
                } catch (e) {
                    console.warn(`Live Wallpaper: ${e.message}`);
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }
}
