// Отдельный процесс: проигрывает видео по кругу в окне, которое расширение прячет в фон.
// Команды приходят в stdin (play / pause); когда stdin закрыт, процесс завершается.
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst?version=1.0';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [path, width, height] = ARGV;
Gst.init(null);
Gtk.init();
const loop = GLib.MainLoop.new(null, false);
let status = 0;
const quit = code => {
    status = code;
    loop.quit();
};

const sink = Gst.ElementFactory.make('gtk4paintablesink', null);
const player = Gst.ElementFactory.make('playbin3', null);
if (!sink || !player) {
    printerr('GStreamer plugins are missing');
    System.exit(2);
}
player.set_property('uri', Gio.File.new_for_path(path).get_uri());
player.set_property('video-sink', sink);
player.set_property('flags', 0x41); // только видео, без лишних преобразований

const picture = new Gtk.Picture({
    paintable: sink.paintable,
    content_fit: Gtk.ContentFit.COVER,
    can_shrink: true,
    // Не даём оконному менеджеру ужать окно на высоту панели.
    width_request: Number(width),
    height_request: Number(height),
});
const window = new Gtk.Window({
    title: 'Live Wallpaper',
    decorated: false,
    default_width: Number(width),
    default_height: Number(height),
    child: picture,
});
window.connect('close-request', () => true);
// Щелчки проходят насквозь к иконкам.
window.connect('realize', () => window.get_surface().set_input_region(new Cairo.Region()));

let wantPlay = true;
let ready = false;
const apply = () => ready && player.set_state(wantPlay ? Gst.State.PLAYING : Gst.State.PAUSED);
// Сегментный seek даёт повтор без паузы на стыке.
const rewind = flags => player.seek(1.0, Gst.Format.TIME, Gst.SeekFlags.SEGMENT | flags,
    Gst.SeekType.SET, 0, Gst.SeekType.NONE, -1);

const bus = player.get_bus();
bus.add_signal_watch();
bus.connect('message::async-done', () => {
    if (ready)
        return;
    ready = true;
    rewind(Gst.SeekFlags.FLUSH);
    window.present();
    apply();
});
bus.connect('message::segment-done', () => rewind(0));
bus.connect('message::eos', () => rewind(Gst.SeekFlags.FLUSH));
bus.connect('message::error', (_b, msg) => {
    const [err, debug] = msg.parse_error();
    printerr(`${err.message} ${debug}`);
    quit(1);
});

const input = new Gio.DataInputStream({
    base_stream: new GioUnix.InputStream({fd: 0, close_fd: false}),
});
const readCommand = () => input.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
    let line = null;
    try {
        [line] = s.read_line_finish_utf8(res);
    } catch (e) {
        printerr(e.message);
    }
    if (line === null) {
        quit(0);
        return;
    }
    wantPlay = line === 'play';
    apply();
    readCommand();
});
readCommand();
Gdk.Display.get_default().connect('closed', () => quit(0));

player.set_state(Gst.State.PAUSED);
loop.run();
player.set_state(Gst.State.NULL);
System.exit(status);
