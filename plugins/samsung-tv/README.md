# Samsung TV

Say "TV off", "TV a bit quieter", "open Netflix on the TV" or "pause the film", to the assistant by voice or in the chat, or
use the **TV** widget. Kepler is one more remote control in your home network; yours and the SmartThings app go on as before.

## What it does

- **"TV" is your channels.** Pick the app you watch TV with once (**TV is** in the widget): "open TV" switches the set on and
  opens it.
- **On and off, volume, mute.** The volume is the TV's own number, so "volume 12" is exactly that.
- **Apps.** Opens those installed on the TV, by name, and knows which one is shown.
- **A film by its name**, in Netflix, Disney+ and Prime Video: "put on Gremlins on Netflix". These apps follow no link from
  outside, so Kepler starts the app anew, takes the profile used last and types the title into its search, as you would
  with the remote. That takes about a minute, in which nobody should press anything. It opens the first hit and cannot see
  whether it is the right one. In Prime Video it stops at the title's page: there the play key may be the one that rents.
  When an app rebuilds its start page, this stops working until the way is taught anew (`lib/title.js`); in Prime Video it
  knows the keyboard with German letters only.
- **The remote's keys.** Play, pause, back, home, arrows, channels by number, source.

- **What to watch.** "Find us a good film": it goes by what you like, your favourites and your streaming services, which you
  enter in the **TV** widget (**What you like to watch**) or just say, and looks up on the web where it runs. The **Films**
  page has the best-known films and series to tick off, so it knows from the start what you have seen; "I know that one" or
  "that was great" is remembered, so it learns your taste and suggests nothing twice.
- **Kepler One.** The TV can be the screen for it (Settings › Voice › Kepler One): Kepler wakes it, opens the page in the TV's
  browser and presses OK until it fills the screen. If the browser shows a hint about its full screen, tick "Do not show
  again" once. Closing it leaves the TV as it was: off, if Kepler switched it on. The TV loads the page from this computer,
  so the computer's firewall has to let it in (the port Kepler's phone app uses, too). Tried on a model of 2019; another
  one may take longer or do some of it differently.
- **"Pause"** alone pauses whatever runs, the music or the TV; when both do, it asks.

## Setting it up

1. Switch the TV on. It has to be in the same home network as this computer; models from 2016 on speak this language.
2. Switch the plugin on and restart Kepler. **Test connection** says which TV answers.
3. Press **Connect** in the widget, or ask the assistant to, and choose **Allow** on the TV within a minute. Volume and apps
   work without it; switching off and the keys do not.
4. To switch it on from here: on the TV, Settings › General › Network › Expert Settings › **Power On with Mobile**.

**It is not found?** Networks that keep their devices apart (a guest network, "client isolation") hide it.
**Nothing asks on the TV?** Settings › General › External Device Manager › Device Connection Manager: Access Notification has
to be on, and Kepler not be denied in the Device List.

## What it does not do

- It cannot see the picture: which film or programme runs, or what a key did, it does not know.
- A TV that does not list its apps is asked for the well-known ones; others cannot be opened from here then.

## Privacy

Everything stays in your home network (ports 8001, 8002, 8080 and 9197 of the TV, SSDP to find it, Wake-on-LAN to wake it). No
request goes to Samsung. The TV's certificate is signed by nobody, so it cannot be checked. Its address, its apps and the
token it gave for the keys are kept in Kepler's own database.

The pictures on the Films page are the one exception: they are fetched once from Wikimedia and TVmaze (CC BY-SA), without a
word on what you ticked.
