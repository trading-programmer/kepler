// Spotify on the owner's phone, started from there. Spotify lists a phone as a device only while its app runs, and an app
// that is gone cannot be woken over the Web API. A play key pressed on the phone itself does, the screen off or not:
// Kepler's app sends it to Spotify (assistant/phoneTasks.js).

import { askPhone } from "../../assistant/phoneTasks.js";

const ANDROID_APP = "com.spotify.music";

// Goes on where Spotify stopped. device: the phone's name, where there are several. Throws as askPhone does.
export const playOnPhone = ({ device = null } = {}) => askPhone("play", { app: ANDROID_APP }, { device });
