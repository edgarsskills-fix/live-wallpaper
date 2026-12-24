import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class LiveWallpaperPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup();
        const file = new Adw.ActionRow({title: 'Видео', activatable: true});
        file.add_suffix(new Gtk.Image({icon_name: 'document-open-symbolic'}));
        settings.bind('video', file, 'subtitle', Gio.SettingsBindFlags.GET);
        file.connect('activated', () => {
            const filter = new Gtk.FileFilter({name: 'Видео'});
            filter.add_mime_type('video/*');
            const dialog = new Gtk.FileDialog({title: 'Выберите видео', default_filter: filter});
            dialog.open(window, null, (d, res) => {
                try {
                    settings.set_string('video', d.open_finish(res).get_path());
                } catch (e) {
                    if (!e.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        console.error(e);
                }
            });
        });
        const battery = new Adw.SwitchRow({title: 'Останавливать при работе от батареи'});
        settings.bind('pause-on-battery', battery, 'active', Gio.SettingsBindFlags.DEFAULT);
        group.add(file);
        group.add(battery);
        page.add(group);
        window.add(page);
    }
}
