# Changes

## Unreleased

**Lean angle and camera tilt** (Pro)
- Two new gauges read the ride’s own sensors. **Lean angle** is how far the bike is leaning, worked out from the GPS track: speed and how fast the heading turns. It works whatever the camera mount, and keeps the biggest lean to the left and right on the ride. **Camera tilt** is how far the camera itself is tilted from level, from its motion sensor; on a bike mount that is the bike, on a helmet it is your head. Both come as a dial, a number or a bar, with the current angle and the record each way. Lean angle needs GPS; camera tilt needs a 360 camera’s motion data.

**Pluto everywhere**
- The app's data folder and the folder imported clips are copied into are now named Pluto too. Existing projects, settings and licences move over the first time this version opens, so nothing needs importing again.
- Updates, the app's identity and its download files are Pluto's own now. Copies installed before the rename still get this update, then carry on as Pluto.

## 0.1.0-beta.33

**Real map under the GPS gauge** (Pro)
- The GPS map gauge now has a real map under the route: a **trail and street map** from OpenStreetMap (Trails, the default for new gauges: trails, ski runs, roads and water on a dark map, with no account or key), or **satellite pictures** of the ground. The route is drawn on top (the part already ridden in the accent colour, a dot where you are now) with the map’s credit in the corner. In the gauge’s Look section, Map chooses Trails, Satellite or None — None keeps just the route, for working without the internet.
- The map is drawn once per clip and kept on this computer, so playing back, exporting and grabbing a frame show the same map without going online again. Squares and rounds both crop to the shape, and a picture is made at the size the gauge is drawn (a small preview or a 4K export keep their line weights).

**Text edit** (Pro)
- Cut an edit by deleting words. In AI tools ▸ Text edit, the talking in your clips is written out as a transcript: click a word to find it (Shift-click picks a run), press Delete, and the video those words were said over is cut out and the gap closes by itself — deleting words in a note, not trimming clips. It cuts across a cut too, when a sentence runs from one clip into the next. ⌘Z puts a cut back.
- The words are made once from the clips' own sound (not the music), with the same speech model Auto subtitles uses, and stay on the timeline as ordinary captions: change the wording, timing or look there, save them as an .srt file, or make them with Auto subtitles instead — Text edit reads whatever captions the edit has.

**Shot match** (Pro)
- Make two cameras look alike. In Color ▸ Shot match, pick the clip to match to and press Match: the app looks at five moments of both clips and evens out colour balance, brightness and how strong colours are, like Shot Match in DaVinci Resolve. "Match all clips to this one" does every other clip in one go (a GoPro and an Insta360 on the same ride, or a clip shot as the sun went in). The match is kept apart from your grade, so you can still change the grade, and the LUT and film look go on top. Strength sets how much is used, its switch compares with and without, and Remove takes it off. It's copied with Copy attributes ▸ Color grade and saved with the project.

**Credits**
- Help ▸ Third-Party Notices lists the libraries and AI models the app uses, with their copyright notices and licences.

**Voice cleanup** (Pro, AI)
- Clear talking on a windy ride. In Sound tools, Voice cleanup takes wind, engine, tyre and road noise out from under the voice, like Enhance Speech in Premiere and Voice Isolation in Resolve. 100% keeps only the voice; less lets some of the ride back in, and changing it is instant. Each file is cleaned once, on this computer, and kept (about 5× faster than it plays); until it's done you hear it as recorded, and AI progress shows how far it's got. The first time, the voice model (16 MB) downloads. On a test of speech under gusting wind and an engine, the noise between words went down by 32 dB and the voice came through 12 dB clearer. Exports wait for the cleanup, so they always have it.
- Wind cleanup, and the Windy ride preset now uses it. The same AI, used only on the wind: it takes out the roar wind makes across the microphones and keeps the rest of the ride (tyres, gravel, voices) and the stereo as recorded. In Sound tools, under Voice cleanup; Windy ride turns it on at 100% with a lighter EQ than before. 100% is set where it still sounds natural: stronger turned what was left hollow and garbled. It shares the cleaned file with voice cleanup, so a file cleaned for one is ready for the other. When the wind drowns everything out, there's too little left to save: wind cleanup can't help then and may make it sound worse.
- The plain Wind reduction filter is gone from Sound tools. Wind cleanup does that job better and keeps the rest of the ride; the Windy ride preset keeps its low cut and EQ (music, which has no AI cleanup, gets those). Projects saved while it existed open with it dropped.

**Smart reframe**
- Smart reframe's keyframes now only point the view. Zoom, fisheye, tilt, roll and colour stay your own: change them once and the whole clip follows, instead of only at one of the many keyframes smart reframe made. Your own keyframes still animate them as before, and a smart reframe keyframe you change becomes one of your own (it stays if you remove smart reframe).
- Flip view 180° (360 clips, in the Smart reframe panel). Turns the whole clip round to face the opposite way, front to back and up to down. Use it when smart reframe points backwards, or to look back the way you came. Press again to turn it back.
- Field of view and fisheye join Pan and Tilt under "Pointing the wrong way?" in the Smart reframe panel (360 clips, and regular clips seen through their lens). Each widens or tightens, or bends, every keyframe by the same amount, so the move keeps its shape; at 0 every keyframe is back as it was.
- Use this lens on all clips (in Lens). Gives every clip of the same kind (360, or regular) the field of view and fisheye you see now, for their whole length. Handy after an auto edit: set the width once instead of clip by clip.

**Auto edit**
- New View choice for 360 rides: Normal, Wide or Very wide. It starts on Wide (it was Normal), and it's set once on each clip, never at keyframes, so you can change it later in one go with Use this lens on all clips. Following the riding only turns the view.

## 0.1.0-beta.32

**Search by what happened**
- Type what you remember in Media's search box and get the moments, not just the files: "jumps", "big jumps", "jumps over 1 s", "jumps over 5 m", "faster than 40 km/h" (or mph), "fastest", "HiLights", "hard hits", "stopped", "360", "today", "yesterday", "November", a place you named, or words said in the clips. Mix them: "big jumps at the pump track yesterday". It reads the ride data every GoPro records, which Premiere's and Resolve's search can't. Above the list it shows what it understood, and each moment shows what happened ("Jump · 1.1 s in the air, 8 m", "Up to 51 km/h") with View (in and out already marked) and ＋ (adds just that moment to the end of the timeline; double-click does the same).
- Name your places. Click the pin on a clip with GPS and type a name ("Pump track"): every clip recorded there shows it, and searching for that name finds the time spent there. Places are kept for all your projects; rename or forget them in Media's ••• menu.
- Find what was said. Search for words, and Media offers to listen to your clips once (the same speech model as Auto subtitles): after that, "said let's go" or "whoa" finds the moment it was said. What's heard is kept, so it's never listened to twice. Words match exactly, as in Premiere.
- Smart bins. Save as smart bin keeps a search as a bin in Media that fills itself as clips are added, as in Resolve. Its search icon shows the moments again. Smart bins are saved with the project.

## 0.1.0-beta.31

**Auto edit** (Pro)
- Auto edit from your rides. Click Auto edit in Media (or AI tools ▸ Auto edit from your rides…), tick the rides, pick a song, and choose a length (30 s, 1 min, 3 min or the song's own), a shape (16:9, 9:16, 1:1, 4:5) and how fast it cuts. The app finds the best moments from what the camera recorded: every jump, your HiLight tags, your fastest stretches and where the bike was thrown around hardest (and loud moments, if you tick them). It keeps them in ride order, spread over the whole ride, and cuts each one on the beat, with each jump's landing right on a beat. "Slow down every jump" slows each one in the air. 360 clips turn to face where you ride. It's saved as a new project, so the edit you had open stays as it was, and every cut is an ordinary clip you can trim, move or swap. On a 25-second pump-track lap it picked 4 jumps for a 20-second edit and took well under a second.
- Fit music to length. Select a song on the timeline and open Fit to length: it's re-cut at its bar lines to last exactly as long as the edit (or a length you choose). Its start and its real ending are kept; bars in the middle are left out, or played again, where they sound alike, and the joins land on phrase lines. What's left over (less than a bar) is taken up by playing it up to 3 % faster or slower with the pitch kept. Fewer joins, Balanced and Closest length choose between fewer joins and smaller ones. Each piece is a music clip you can trim; moving one moves the whole song, and Put back as it was undoes it. A song without a clear beat fades out at the right time instead.

**Fixes**
- Panning after a Keep direction keyframe works again. After a keyframe set to keep its direction, the preview kept showing that direction whatever you panned to, and a keyframe added or changed after it showed no change, even though it was saved. (The picture is drawn at its frame's start, a few milliseconds before the playhead, which counted as before the keyframe.)


## 0.1.0-beta.30

**Keyframes**
- Moving the view between keyframes no longer adds a keyframe by itself. The new view shows at the playhead, and is kept only when you add a keyframe there (K, or Add keyframe). Move the playhead or play and it goes back. On a keyframe, moving the view still updates that keyframe, and other changes (colour, effects) still set a keyframe at the playhead.
- Keep direction. Turn on "Keep direction until the next keyframe" on a keyframe (Reframe → Keyframes) and the view keeps pointing that way in the world, whatever the camera does, until the next keyframe. The next keyframe can keep its own direction or move freely. Kept stretches show as a line on the clip in the timeline.
- A ◆ beside every colour, effect and transform setting, as in DaVinci Resolve. On a clip with keyframes, a setting whose ◆ is empty has one value for the whole clip: change it anywhere and it changes everywhere, with no keyframe added. Click the ◆ to animate that setting from the playhead; it then changes from keyframe to keyframe (filled ◆: a keyframe here; click it to take the setting out of this keyframe). Right-click the ◆ to stop animating it and keep the value at the playhead for the whole clip. In projects made before, a setting that already changes between keyframes counts as animated.

## 0.1.0-beta.29

**Fixes**
- Stabilization and subject tracking on long rides. On some clips over about 15 minutes, stabilization made the picture shake more instead of less (High shook most), and subject tracking lost the rider within a second. The app checks how the camera's motion sensor lines up with the picture, and over a long ride the camera's own sense of level drifts a little, so that check failed and the app read the camera's motion back to front. It now checks one minute at a time. On a 25-minute MAX 2 ride, High stabilization went from 4.6 to 0.6 pixels of shake per frame (2.3 with stabilization off), and a rider that tracking used to lose after 0.9 s is now followed all the way.
- Sound level and sound spectrum gauges no longer make playback stutter. Their sound is now worked out ahead, in the background, as soon as the gauge is on the timeline, and kept, so playback only shows bars and levels that are already there. A clip is only worked out once: next time (even after restarting the app) it's ready straight away. Before, a newly added Sound level gauge read the whole clip's sound while it played, and playback fell behind by about a tenth.

## 0.1.0-beta.28

**Export**
- Your own bit rate (Pro). In Export, set Quality to Your own bit rate and type the Mbit/s you want, from 1 to 400, for H.264, HEVC and 10-bit HEVC (ProRes keeps its own). It's saved with your own export settings. The export holds to that rate rather than saving bits on simple shots. On a Mac, H.264 and HEVC stop at about 240 Mbit/s; 10-bit HEVC reaches 300 on busy footage (about 250 on a smooth sky).

**Fixes**
- Speed, distance, map and jump distance now work on rides where the camera never marked a GPS fix but still recorded a usable track (a MAX 2 clip read as "no GPS" although it measured 52 km/h). Position glitches that a weak signal brings are left out, so the map and distance don't jump around.
- Airtime no longer counts picking up or putting down a camera that was standing still as a jump. When GPS shows you weren't moving, a dip and a knock aren't a jump (a 15-minute clip from a camera left standing used to show one 0.4 s "jump" at the very end).
- Holding the left arrow on big clips (like a HERO's 4000×3000 10-bit video) now steps back smoothly, one frame after another, instead of stopping for about half a second every few frames. While the key is held the picture is a little softer; the sharp frame comes up as soon as you let go.
- Subject tracking on 360 clips when you come right up to the camera: riding past it at arm's length used to lose you for good. Now the tracking follows you through the pass (from tiny, to filling the view, to riding off the other way) and picks you up again as you ride away. Auto zoom opens up as far as it needs while you're close (up to the Widest zoom, which now goes up on its own for a track like this), then closes back in. It keeps the size you framed instead of zooming in tight all along, and when you ride out of sight the view holds still instead of drifting.
- Subject tracking now frames what you selected, at its real size. Draw the box around your whole body and bike and the view keeps all of it in frame, centred, as you ride up to the camera (it used to slide onto your helmet and cut the bike off). Draw it around a face and it frames the face. As you ride away it zooms back in, so you stay about the same size instead of shrinking into the distance. This works when you're the only thing moving, such as a camera set beside the trail. Auto zoom also eases in more gently when it starts far from the subject, and zooms back in calmly after a close pass.
- Zooming on a tracked subject is easier to find: while the view follows the subject, Lens shows "Zoom on subject" in place of the locked Field of view, and the same slider is now first in Subject tracking (it used to be "Subject size", further down). Scrolling over the preview still does the same.
- Windows: shortcuts, menus, tooltips and hints now show Ctrl, Alt and Delete instead of the Mac's ⌘, ⌥ and ⌫. Ctrl-dragging a clip or keyframe to move it freely, Ctrl-clicking jumps to pick several, and Ctrl-dragging a toolbar item now work there too.
- Links can no longer open a web page inside the editor: they open in your browser. A video dropped outside the areas that take it is ignored instead of replacing the editor.
- A gauge with nothing to show (a clip with no GPS, or no ride data at all) now says why in its Look section and what to do about it.
- The problem report no longer leaves out an error when lots of notes were logged in the same minute, and nothing of the editor keeps running behind the "Something went wrong" screen.
- Help → Report a Problem now always includes graphics errors (they sometimes went missing).
- When the graphics card crashes or resets (it happens on some Macs under heavy load), the preview no longer stays black or frozen until you restart. The preview, the film strip, the scopes, backward scrubbing and preview copies start again on their own within a second or two, and a short note tells you what happened. An export that was running stops and says so, instead of saving blank frames.
- Pinching on a trackpad (or Ctrl/⌘ + scroll) over the timeline now only zooms it; it used to scroll the timeline sideways at the same time. Scrolling over the picture no longer scrolls anything else either.
- Playing while recordings are being copied from a card stays smooth even when the computer is busy: the copy now steps aside while something plays (it runs a bit slower meanwhile, and back at full speed when you stop).
- The problem log no longer fills with an error line on every AI run: the AI engine's own notes ("some nodes were not assigned to the preferred execution providers") are kept as notes.
- Subject tracking at the very closest moment: as you passed right by a 360 camera, the view aimed at your legs and bike and your head went off the top of the picture. It now keeps your head and body in and lets the lowest part of the bike go first.
- Subject tracking started with the box a little off the rider: it now settles onto the rider within the first second instead of staying on their feet or the ground beside them.

## 0.1.0-beta.27

**Editing**
- Copy and paste attributes. Right-click a clip and choose Copy attributes (⌥⌘C), then right-click another and choose Paste attributes… (⌥⌘V). A window lets you tick what to paste (color grade, color ranges, input color, view and lens, stabilization, effects, noise reduction, position and crop, masks, lens matching, volume and sound) and which clips get it, so one grade or view can go onto a whole ride at once. What the copied clip changed starts ticked. Settings that move with keyframes can come along too, timed from each clip's start. One undo takes the paste off. The Inspector has Copy and Paste buttons next to the clip's name as well.

**Fixes**
- Lens details on regular clips: Bend now moves smoothly across its whole range. Above about 110% on Wide and SuperView clips it used to cut off or smear the corners, then snap back to how it started past 130%. Its tip had the directions the wrong way round: raise it if straight lines still bow outwards after straightening, lower it if they bow inwards. On a Linear clip the lower half of the slider now does something too.
- Scrubbing at ½, ¼ and ⅛ preview: dragging backward now follows the pointer frame by frame (it used to show about one picture a second on GoPro clips, so it looked choppy).
- Arrow keys no longer flash a frame a few before the one you stepped to before showing the right one. The picture stays put until the exact frame is ready.
- Lens details explains that with the Original lens, Recorded width and Bend don't change how the picture looks (only how panning and stabilization move it), and that Custom under Lens is where they straighten it.

Known limit: holding the left arrow key on very big 10-bit clips (4000×3000, like HERO 4:3) at full preview still pauses for about half a second now and then.

## 0.1.0-beta.26

**AI tools**
- Sharper picture is gone. It was too slow to be worth it. Projects that used it open as before, without it; smooth slow motion on those clips stays on. The Clip panel's section is now called Smooth slow motion, and the sharper picture AI model is deleted from your computer to free the space.
- Smooth slow motion on regular (not 360) clips no longer takes hours or sits at 0%. It used to make a copy of the whole clip at its recorded size, 4K or 5.3K, before the export could start. Now the export makes the in-between frames as it goes, at its own size, the way it does for 360 clips: about 0.6 s a frame for a 1080p export of 4K footage on an M4 MacBook Air. Like 360, the preview shows the clip without them. The old copies are deleted from your computer, and AI progress now lists smart reframe and model downloads.

**Smart reframe**
- If smart reframe points the wrong way, fix the whole clip with one slider. After a clip is reframed, Reframe ▸ Smart reframe has Pan all keyframes and Tilt all keyframes for 360 clips, and Move all across (or Move all down) for regular clips that fill the frame. Every keyframe moves by the same amount, so the move keeps its shape. Double-click a slider to put it back.

**Jumps**
- Jumps no longer end early on soft landings. Reaching for the landing could stop the airtime counter a third of a second before the wheels touched; a jump now ends where the G reading first gets back above 1 G.

**Gauges**
- The sound spectrum gauge no longer shakes. Falling bars and their peak caps used to jump up and down many times a second, in the preview and the export; they now fall smoothly. Reading a clip's sound for the gauge no longer slows playback.

## 0.1.0-beta.25

**Free plan and Pro**
- The app now has a free plan and Pro. On the free plan, every tool can still be tried in the preview; Pro tools carry a small Pro badge. Exporting an edit that uses one shows what needs Pro, with a 7-day free trial.
- Free exports go up to 1080p at 30 fps in H.264, with a small "Made with Pluto" mark in the corner. 720p exports have no limit; 1080p ones are limited to 3 a month. The export window shows how many are left.
- Pro removes the mark and the limits, and unlocks 4K, 60 fps, HEVC, 10-bit and ProRes, layers, masks, multicam, compound clips, advanced colour, every title, transition, effect, film look and gauge, the sound tools, the AI tools, the export queue, batch export and saved export settings.
- Menu ▸ Get Pro… shows your plan, takes a licence key and starts the trial.

**Colour**
- Each colour wheel you've changed (Lift, Gamma, Gain, Offset) has an eye next to its name. Click it to hide just that wheel's change and compare; click again to bring it back. The setting is kept while hidden, in the preview and the export.
- A clip can have up to four qualifiers, each picking its own colours with its own change, like the greenery and the dirt at once. In the Qualifier section, + Add starts another; each has its own tab, Remove and on/off switch, and Show what is picked shows the one you are on. Each picks from the picture before any of them changes it, so they don't change each other's pick. Projects with one qualifier open with it.

**Masks**
- Colour masks now have their own effects: blur, sharpen, grain and glow, only inside the shape. They also gain highlights, shadows and tint.
- A selected mask's controls come in labelled groups (What it does, Light, Colour, Effects, Shape, Movement), each with a line saying what it changes, and every slider explains itself when you point at it. Light, Colour and Effects each have their own Reset.
- Show mask outlines (in the Masks section) hides the outlines of every mask on the preview, so you can judge the picture. The masks still work and can still be dragged. Outlines never show in exports.

**Jumps**
- Jumps no longer end too early. Reaching for the landing used to stop the airtime counter while you were still in the air; a jump now ends when the wheels touch down.

**Gauges**
- Gauges now count over their whole time on the timeline: distance, airtime, jump totals and the timer carry on across clips instead of starting again at each cut in the video. Cut the gauge itself (S) to start a new count. To get the old behaviour, turn on “Start again at each cut in the video”.
- The Carbon gauges are rebuilt from a photo of real carbon fibre weave, under a glossy clear coat, set in a brushed gunmetal rim with a fine line in the accent colour.
- The Cockpit gauges get a brushed metal plate, proper screws, a lit face and round numbers on the scale. The Moto rev counter's scale uses round numbers too.
- Speedometers have a tapered needle with a metal centre cap; dials glow and show a dot at the reading; bars are filled in the accent colour with a gloss line; gauge names are quieter and spaced out; and the shadow behind numbers is stronger, so they read better on bright skies and snow.
- The sound spectrum gauge is smooth in the preview: the bars no longer flicker, playback no longer hitches while a clip's sound is read, and bars show straight away when you start playing mid-clip. The sound level gauge stutters less too.
- Retro LCD, Ring and Badge are gone. Gauges you made in them now use Sport (Retro LCD and Badge) or Arc (Ring), in the same place and size.

**Beginner level**
- The Beginner setup now has the frame shape picker (16:9, 9:16, 1:1 and the rest) in the window toolbar. If you already use Beginner, it's added once; take it off in Customize if you don't want it.

**Projects**
- The ⋯ button and right-click on a saved project now open their menu (Open, Rename, Duplicate, Show in Finder, Move to Trash). It used to open behind the Projects window.
- Click a project's name once to rename it.

**Smart reframe**
- Remove smart reframe takes it off in one step: every keyframe it made goes, and the view, fit and steadying go back to how they were. Keyframes you added yourself stay. It's in the Reframe panel next to Smart reframe this clip, on the right-click menu of a smart keyframe, and in AI tools for the whole edit. Undo brings it back.
- Running smart reframe again on a clip replaces the earlier run instead of adding more keyframes.

**AI progress**
- See what the AI tools are working on: while smooth slow motion or a sharper picture is being made, the status bar shows the clip and how far along it is. Show (or AI tools ▸ AI progress…) opens a list of every improved copy your edit wants: the one being made with its time left, the ones waiting their turn, and any that couldn't be made, with Try again. Smart reframe and AI model downloads show there too. If a copy stops moving, it says for how long.

**AI on 360 videos**
- Smooth slow motion and Sharper picture now work on 360 videos. They are made while exporting, from the view you framed, so the preview shows the clip without them (the Clip panel says so).
- A 360 export with smooth slow motion no longer sits at 0%: it used to build an in-between copy of the whole sphere before starting, which could take hours. It now shows progress frame by frame.
- Cancelling an export stops straight away, even in the middle of an AI picture.

## 0.1.0-beta.24

**Jumps**
- Remove jumps that aren't jumps: click a jump's yellow arc on the timeline (Shift-click to pick more) and press ⌫, or right-click it and choose Remove jump. Each jump in the Inspector's Airtime list has a remove button too. Removed jumps leave the timeline, the airtime and jump distance gauges and your export. Undo, or Bring back in the Airtime section, restores them.
- A jump off a kicker is now timed from the lip. A ski jump that showed 0.16 s in the air now shows its real 1.07 s: the time used to start just before the landing, because the reading in the air never dropped near zero.
- A hard landing now counts from the moment of impact, not its hardest moment, so those jumps are timed a little more exactly.

## 0.1.0-beta.23

**Fixes**
- Jump detection no longer counts skiing or riding through a choppy car park or similar jostling as jumps, and catches a real hard jump that rough-but-mild ground was hiding from it.

## 0.1.0-beta.22

**Fixes**
- Stepping back with the arrow keys now moves exactly one frame per press, straight to that frame. Before, the picture could freeze, flash a frame from further back, then land. A step back now usually shows in a frame's time (it took about a quarter of a second on 60 fps footage).
- Holding an arrow key keeps the picture moving and stops exactly where the presses add up to, without jumping forward on the way.
- Dragging the playhead slowly backward, for example with the trackpad, no longer freezes on an earlier picture for a second or more.

**Other cameras**
- 360 recordings from Insta360 (X3, X4, X5 and newer, .insv), DJI Osmo 360 and Osmo 360 II (.OSV) and Ricoh Theta S now open as 360: the two lenses are stitched as you watch, using the calibration each camera keeps in its files. Aim, track, stabilize, level the horizon and export them like GoPro clips.
- Their motion sensors are read, so stabilizing and levelling work without "Stabilize from the picture". The Osmo 360 II's GPS and the cameras' accelerometers feed the speed, map and G-force gauges.
- An Insta360 X3 recording kept in two files (…_00_… and …_10_…, one lens each) opens as one clip; import either file. Insta360's low-resolution LRV copies and the Garmin VIRB's GLV copies are left out when the full recording is there.
- DJI Osmo Action 5 Pro clips open and play, with their accelerometer for the G-force gauge. Garmin VIRB 360 and the original GoPro MAX open as before.
- Not yet: matching the colour of the two lenses on these cameras, and older Insta360 cameras (ONE X2, ONE RS).

## 0.1.0-beta.21

**Faster**
- The app starts faster, and uses less of the computer's processor while the preview is paused or playing, so laptops stay cooler and batteries last longer.
- 1080p export is about 10% faster. Preview copies, AI copies, tracking and stabilizing from the picture also wait less between pictures.

**Saving**
- Opening another project (or starting a new one) while your edit was never saved now asks to save it first, with Save, Don't save and Cancel. Before, it was quietly kept in Projects under a date.
- Saving can no longer leave a half-written autosave or project file behind.

**Fixes**
- A cancelled or failed export no longer leaves a broken video with the chosen name in the folder, and gives back the graphics memory it used.
- Smooth slow motion and sharper pictures copies now show their size in the Media panel's ••• menu, with a button to delete them. A copy is never made twice at once, so an export can no longer end up with a broken one.
- Preview copies: changing the preview size, or clearing the copies, while one was being made no longer leaves that clip without a copy.
- A file whose first picture is damaged no longer stays on "Opening…" or stops the timeline's picture strips.
- Finding missing files: one file in the folder that can't be read no longer stops the whole search.
- Long playback no longer holds on to all the sound it has already played, and scrubbing backwards no longer keeps memory after a read fails (a card pulled out, a file moved).
- Long 10-bit and ProRes exports no longer build up leftover work in the background as they go.

## 0.1.0-beta.20

**Fixes**
- 360 clips: no more pink or cyan line where the two lenses meet. On some recordings (8K Max 2 clips, for one) the lenses differ a little in colour and brightness right at the join, and a strong grade made that a visible edge with a different hue on each side. The app now measures that difference along the join for each clip (in the background, under a second) and blends it away gently on both sides. Export and preview copies get the same correction.
- Lens match now compares the lenses after that correction, so it only fixes what's left over a whole lens (a hazy or darker lens).

## 0.1.0-beta.19

**Fixes**
- 360 clips filmed in 8K on the Max 2: the two lenses now join without a visible seam. Before, a strip of the picture where they meet was left out, so things across the join looked cut and shifted (a building could lose a sign). 5.6K clips were already right and are unchanged.
- Lens match also compares the right spots on 8K clips now, so matching the two lenses' colour and brightness works on them too.

## 0.1.0-beta.18

**Direction lock (360)**
- Stabilize ▸ Direction lock keeps the view pointing one way for the whole clip, level, however you turn or lean: the trail ahead, or a friend behind you. Aim the view, then turn it on; the picture doesn't jump. Drag the preview, or use Direction and Up / down, to aim it again. Face forward and Turn around set it in one click.

**Export**
- Exporting in another shape (a 9:16 preset for a 16:9 edit, for example) reframes each clip for it instead of squeezing the picture. 360 clips keep their direction and zoom; regular clips fill the frame and pan with the action. Your edit is untouched, and a checkbox in the export dialog turns this off.

## 0.1.0-beta.17

**Fixes**
- Keyframes after subject tracking: once tracking stops and holds its last view, keyframes placed after that point now set the view again. Before, every change on them went into the one held view, so they all ended up the same. The view eases from the held view over to the first of those keyframes.

## 0.1.0-beta.16

**HiLight tags**
- The moments you tagged on the camera while recording (the HiLight button, or "GoPro, HiLight") now show up in the app: a yellow star at each on the timeline, and the number of tags next to the file in Media.
- Clip ▸ HiLight tags lists them; click one to go there. Add as markers puts a marker at each, so they're in the Markers panel and in YouTube chapters.
- Works with HERO cameras and the Max (old and new ways the cameras store tags), and with long recordings the camera split into several files.

**Fixes**
- Keyframes: a value typed into a slider's box no longer ends up on another keyframe when you click that keyframe's ◆ next. It stays on the keyframe you typed it on. Opening a box and clicking away without changing it no longer adds a keyframe.
- Airtime: a wheel that clips the lip or the next roller mid-air no longer splits one jump in two.

## 0.1.0-beta.15

**Sound spectrum gauges (Gauges ▸ Sound spectrum)**
- Shows how strong each pitch is, moment by moment, from deep bass on the left to the highest sounds on the right, in five looks: Bars (with peak caps that hold, then drop), Mirrored, Circle, Curve and LED meter. Each comes in the Classic, Minimal, Neon and Carbon designs; Text and Accent set its colours.
- It moves to the music while music is playing, and to the clip's own sound otherwise. Listens to (in Look) can fix it to one or the other.
- The preview and the export draw the same bars, also when scrubbing or exporting a part.

## 0.1.0-beta.14

**AI tools (the AI tools button in the toolbar)**
- Smart reframe to 9:16: turns a wide edit into a tall one for Reels, TikTok and Shorts (or 1:1 and 4:5) and keeps the action in view. Regular clips fill the frame and pan to follow what moves, or where you're heading on a ride. 360 clips point the view the way you travel, from GPS when the clip has it, kept steady and level. The result is ordinary keyframes you can change. One clip at a time: Reframe ▸ Smart reframe.
- Regular clips that fill the frame have Part shown across and Part shown down (Reframe ▸ Framing), to choose which part of the picture is shown, and to keyframe a pan.
- Auto subtitles: listens to your clips' own sound (not the music) and writes what's said as captions on the timeline, in English and many other languages. Each caption is ordinary text you can change. Save them as an .srt file for YouTube and other sites.
- Smooth slow motion (Clip ▸ Smooth & sharp): makes in-between frames where a clip plays slowly, so slow motion flows instead of stuttering.
- Sharper picture (Clip ▸ Smooth & sharp): makes a regular clip 2× or 4× bigger and sharper, up to 4K. Good for older or phone clips. It is slow: several seconds per frame.
- The AI models download the first time a tool needs them, once each (78 MB for speech to text, 23 MB for slow motion, 5 MB for sharper pictures). They run on this computer: nothing you film is uploaded. AI tools ▸ AI models on this computer lists them, and removes them to free space.

## 0.1.0-beta.13

**Regular (not 360) videos edit like in any video editor**
- A regular video, such as a phone clip or an edit from another app, is now moved, sized and cropped as a picture. Drag it on the preview to move it, and scroll or pinch to make it bigger or smaller. Transform (now in the Reframe panel, at every level) sets position, size, turn and crop, and the crop is a share of the video itself.
- Regular videos start whole (Fit), with black where they don't reach the frame's edges. Fill is one click away under Framing.
- A new project takes the shape of its first regular video: a portrait phone clip makes a 9:16 project. A note says so, and Frame shape in the toolbar changes it back.
- The 360 view controls (Pan, Tilt, Roll) are only shown for 360 videos. Lens tools are only shown for regular clips from a known camera, such as a GoPro.

## 0.1.0-beta.12

Fixes and additions from testing.

**Getting started**
- Choose how much editing you have done: Beginner, Intermediate or Pro, on the welcome screen, in the Layouts menu, or Customize ▸ Layout. Beginner shows just the essentials (fewer panels, toolbar buttons and settings); Pro opens Markers and Scopes too. Anything hidden can be shown again.

**Text and gauges**
- Cut a selected text or gauge at the playhead: S splits it, Q and W cut off the part before or after. They also snap to clip ends, markers and music beats while dragged.
- Alignment guides: while dragging text or a gauge on the picture it snaps to the middle, the safe margins and the edges and middles of the other items, with a line showing what it lined up with. Hold ⌘ to place it freely.
- Gauges count only the footage under them: distance, airtime, jump totals and the timer start at zero where the gauge starts, skip anything cut out, and start again at each cut in the video (turn on “Keep counting across cuts” to carry on through cuts). A gauge you cut in two starts again from the cut.
- New Sound level gauge: how loud the clip's own sound is, as a number, dial, meter, bar or scrolling graph.

**Fixes and settings**
- A regular video is no longer treated as 360 because of its name and shape (for example one exported from a 360 video): only files tagged as 360, or GoPro's own 360 files, are.
- Markers: right-click a marker on the ruler to delete it, or press Shift+M at the playhead.
- Stabilization presets are now Low 50 ms, Medium 100 ms and High 300 ms.
- Windy ride sound preset: wind reduction 80%, low cut 200 Hz, mids +1 dB, treble +3 dB.

## 0.1.0-beta.11

Milestone 4: colour and finishing.

**Grading** (Color panel)
- Color wheels: Lift (shadows), Gamma (mid-tones), Gain (highlights) and Offset (everything). Drag a wheel's dot towards a colour to tint that part of the picture (Shift for fine steps, double-click to centre); the slider under each makes it brighter or darker. Wheels keyframe with the rest of the colour.
- Curves: Luma, Red, Green and Blue, plus Hue vs sat, Hue vs hue and Luma vs sat. Click to add a point and drag it; double-click a point, or drag it away, to remove it. One press for a gentle S-curve.
- Qualifier: changes one range of colours only, like making the sky bluer or the grass greener. Start from Sky, Greenery, Skin, Dirt or Water, set the hue, saturation and brightness it picks, and see what it picks in white with “Show what is picked”.
- Power windows: a mask can now have its own colour (Effects ▸ Masks ▸ Color): exposure, contrast, saturation and temperature inside the shape, with soft edges, keyframes and following a tracked rider like any mask.
- Film looks: nine looks of our own (Warm print, Teal and orange, Faded 70s, Slide film, Bleach bypass, Cross process, Night city, Silver mono, Sepia) with a strength slider, over your grade and LUT. “Save as .cube…” takes a look to other apps.
- Every new tool has an on/off switch to compare with and without it.

**Scopes** (View ▸ Scopes, or the Color & effects layout)
- Waveform, RGB parade, vectorscope (with colour targets and the skin-tone line) and histogram of the clip you are grading, worked out on the graphics card as you play and grade.

**Noise reduction** (Color panel)
- In each frame: smooths grain and colour speckle and keeps edges sharp.
- Across frames: averages each pixel with the frames before it where nothing moved, the cleanest result for night and indoor shots. It shows while playing and in exports.

**Stabilizing clips without motion data**
- Phones, action cameras without a gyro and edited files can now be stabilized: Stabilize ▸ “Stabilize from the picture” works out the shake from the picture itself, once per file (it takes about as long as the clip), then Low, Medium, High, Custom and Crop work as for GoPro footage. The result is kept on this computer.

**Effects**
- New: Bloom and Halation (Film & light), and a Glitch & tape section with VHS, RGB split and Camera shake. New quick looks: VHS tape, Glitch, Film print, Handheld.

**Transitions**
- 17 more (40 in all): Split open, Corner, Fan, Blinds, Checkerboard, Diamond, Star; Cover from left, Cover up, Cover down, Uncover, Drop in, Whip up, Whip down; Zoom out, Shake and Glitch.
- The transition picker shows each one as a small picture that plays when you point at it.

Older versions open these projects without the new grading.

## 0.1.0-beta.10

Milestone 3: motion and sound.

**Curves**
- A Curves section (Reframe) shows how the picture moves between two keyframes. Pick Ease in and out, Linear, Ease in, Ease out, Overshoot, Bounce or Hold, or drag the two handles for a curve of your own (Shift keeps a handle level).
- Framing, Position and size, Colour and Effects can each move on a curve of their own (for example, colour holds while the framing glides).

**Motion titles**
- Toolbar ▸ Titles: 21 titles that move in and out by themselves, in your colours and font. Lower thirds, title cards, end cards (Thanks for watching, Credits roll, Fade out card) and location tags (Map pin, Coordinates, Date stamp, Trail sign). Point at one in the Inspector to see it move.
- Titles fill in ride words: {gps}, {alt}, {date}, {time} and {speed} come from the camera's GPS and clock.
- Text path (Inspector, for plain text): text runs along an arc, a wave, a circle, or a line you draw.

**Sound tools** (Inspector ▸ Sound tools, for clips and music)
- Wind reduction: turns down the low roar of wind across the microphones and keeps voices and engine sound.
- Low cut, a three-band EQ (bass, middle, treble) and a compressor (Gentle, Voice, Punchy, Even out), with one-press settings for a windy ride, talking, engine sound and a clean-up.
- Ducking: tick “This is talking” on clips where someone speaks, and set music to “Lower under talking”: the music goes down while they talk and comes back after.
- What you hear while editing is what you export.

**Export**
- Sound level for every export (not only the one-press settings): −14 LUFS for YouTube and social media, −16, −23, or as mixed. Peaks are now held under −1 dB true peak (between samples, too), and peaky sound still reaches the level.
- After an export, a meter shows its loudness and peak.
- Export queue: “Add to queue…” exports in the background while you keep editing. Toolbar ▸ Queue shows each export with Pause, Resume, Cancel and reordering.
- New one-press settings: YouTube 1080p and Archive (ProRes). Save your own settings under a name.
- Media ▸ ••• ▸ Export several videos: each chosen video is exported on its own, with one set of settings, into one folder.

Projects with curves, titles or sound settings open only in this version or later.

## 0.1.0-beta.9

- Fixed the update check getting stuck on “Checking for updates” on Mac (seen since beta 6). Clearing away the previous update’s download never finished, because of how the app’s own files are stored, and every later check waited for it. It now finishes, and a clean-up that takes too long no longer holds up an update. Macs on beta 6, 7 or 8 need to install this version once by hand (download the .dmg); updates work by themselves after that.

## 0.1.0-beta.8

Fixes from testing beta 7, and the rest of milestone 2 (layers).

**Fixes**
- The update check no longer stays on “Checking for updates”: it gives up after a while with a clear message, and the next check starts afresh. A download that stops arriving is given up too.
- Airtime and jump distance count every jump in the recording, so totals and bests are right when a clip is trimmed.
- Split, delete left and delete right act on the selected clip on V2–V6 (and say why when the playhead isn’t over it or its track is locked).
- Gauges and titles are trimmed with the footage: after a cut or a deleted clip they end with the video, and those only over the cut part go. Deleting a clip closes the gap for everything after it.
- Track buttons (show, lock, mute) sit in a column beside the tracks, so the start of a clip on V2–V6 can be trimmed.

**Tracks V2–V6**
- Tracks are nearly as tall as the main row, and show keyframes, speed ramps, jumps and the tracked part, all editable as on the main row.
- Subject tracking, speed ramps and keyframes work on clips on V2–V6 (right-click ▸ Track subject from here).
- Gauges can show a V2–V6 clip’s ride data (Gauge ▸ Look ▸ Ride data from). A gauge added while such a clip is selected uses it.
- Solo sound (Clip ▸ Audio, or right-click): while that clip plays, the other clips are silent.

**Colour and effects**
- A small switch beside each setting in Color and Effects turns it off to compare (the setting is kept).

**Interface**
- Two new layouts where the timeline runs under one side panel: Tall inspector and Tall media.
- The timeline zooms out much further (an hour fits on screen).

**Export**
- One-press settings for YouTube, YouTube Shorts, TikTok, Instagram Reels, Facebook and Snapchat: size, frame rate, bit rate, and sound brought to −14 LUFS with peaks under −1 dB. The edit is reframed to the platform’s shape for that export only, and you’re warned when it’s longer than the platform takes.

**Compound clips**
- Right-click a clip ▸ Make compound clip (with the next clip, or to the end): the clips, with what is over them on V2–V6, become one clip. Double-click it to open it; a bar above the timeline leads back. Break it apart again from the same menu.

**Multicam**
- Timeline toolbar ▸ Multicam: pick 2 to 4 videos of the same moment; they’re lined up by sound (or the cameras’ clocks).
- While it plays, press 1–4 (or click an angle above the timeline) to cut to that camera. Right-click any cut ▸ Switch angle to change it later.

Projects with compound clips or multicam open only in this version or later.

## 0.1.0-beta.7

The first part of milestone 2 (layers): clips over the main row.

**Picture in picture and split screen**
- Video tracks V2–V6 above the main row. Put a clip there with E, the layers button on a Media item, or by dragging it onto the row above the main row.
- Drag a clip on a track to move it (up or down to change track) and drag its edges to trim it. It moves along when the main row is trimmed or a clip is inserted.
- Each track can be hidden, locked or muted.
- Click a picture in the preview to select it; drag to move it, scroll to resize it.
- Layout (Inspector ▸ Clip): picture in picture in any corner, side by side, stacked, three across, a grid of four, three stacked for 9:16, or full frame.
- Transform (Inspector ▸ Clip): position, size, crop, turn, opacity, rounded corners, border and shadow. Keyframe it to animate.
- Clips on the tracks play their sound, and exports include them.

Projects with tracks open only in this version or later.

## 0.1.0-beta.6

- Checking for updates right after an update had installed could fail with “directory not empty”. The old download is now cleared safely, and a check no longer trips over it.
- When an update fails because of the disk rather than the internet, the message says to restart the app instead of checking the connection.

## 0.1.0-beta.5

**Editing**
- Markers with notes and colours (M); a Markers panel; copy them as YouTube chapters.
- Snapping (N) to clip edges, the playhead, markers and music beats; hold ⌘ (Ctrl on Windows) to drag freely.
- Beats are found in music automatically and shown on it; scrubbing stops on them, so cuts land on the beat.
- Roll, Slip and Slide tools (Shift+N, Y, U; A for Select).
- JKL: play backward and forward, faster with each press; K stops.
- Source view: look at a Media clip on its own, mark in (I) and out (O), then Insert (,) or Overwrite (.) at the playhead.

**Media**
- Star ratings, favourites and rejects, search and filters, and folders.
- Missing videos stay in the project (shown as missing) and can be found again in a folder or on a card, even when renamed.
- See how much room the preview copies take, and delete them.

## 0.1.0-beta.4

The first version that arrives by itself: copies on beta 3 download it in the background and
offer to restart into it (or choose Check for Updates).

- Project pictures on the Projects page now last after the app quits (beta 3 saved them in a way
  that was lost on restart; those show a plain icon until the project is saved again).
- Tests for updating and for the Projects page.

## 0.1.0-beta.3

New:
- **Updates by themselves** (from this version on): the app checks for a new version when it
  starts and every few hours, downloads it in the background, and shows “Version … is ready”.
  Click **Restart to update**: your work is saved, the new version is installed and the app opens
  again. Check by hand with **Check for Updates…** (app menu on Mac, Help on Windows). On a Mac the
  app must be in the Applications folder; the portable Windows version shows a download link.
- **Projects page** (toolbar button, File → Projects…, ⌘⇧P / Ctrl+Shift+P): every saved project
  with a picture, when it was last changed, how many clips and how long. Click one to switch to
  it; right-click to rename, duplicate, show it in Finder / File Explorer, or move it to the Trash.
- **Save without exporting**: Save (⌘S / Ctrl+S) asks for a name the first time and puts the
  project in Projects; after that, changes are saved as you go. Save Project As… saves anywhere
  else, and New Project (⌘N / Ctrl+N) starts a clean edit.
- Switching projects never loses work: the one you leave is saved first, and an edit that was
  never saved is kept in Projects under the date.

## 0.1.0-beta.2

Fixes:
- The app could open to an empty grey window, after a newer version of it had been used on the
  same computer. Projects saved by newer versions now open (with a note about what they added that
  this version doesn't show).
- If the window ever fails to draw, it now says so and offers Try again, Start fresh (your last
  session is kept) and a problem report, instead of staying blank.

## 0.1.0-beta.1

The first beta.

**Editing**
- GoPro Max and Max 2 360° footage (`.360`) and regular action-camera videos: aim the shot after
  riding, follow a subject, stabilize, straighten the horizon.
- Import by dragging videos or whole folders onto the window, or straight from a memory card
  (every file copied and checked; recordings split into chapters are joined back up).
- Timeline with trimming, splitting, speed ramps and slow motion, transitions, music and titles.
- Colour tools, LUTs, lens looks and motion blur.

**Ride data**
- Gauges for speed, G-force, altitude, distance, airtime, jump distance, a GPS map, a timer and the
  time of day, in 12 designs, or a matching set in one click.
- Airtime: every jump is found from the camera's motion sensor, marked on the timeline, and listed
  with its time in the air, its distance (with GPS) and its landing.

**Export**
- H.264 and HEVC; 10-bit HEVC and ProRes 422 HQ for further grading.

**Getting started**
- A welcome screen and a short tour (Help → Show Tour Again).
- Help → Report a Problem copies what's needed to look into a problem.

Known limits: the app isn't signed yet, so the first launch needs one extra step (see below).
Jump distances need the camera to have a GPS fix while riding.
