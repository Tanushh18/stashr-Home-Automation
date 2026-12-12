const HELP = `🎬 <b>Video maker</b> (pictures + a song → MP4)

1. Send one or more pictures (as a file for full quality).
2. Send the song as an audio file (MP3, WAV, M4A, AAC, FLAC, OGG; up to 20 MB).
3. Answer three quick questions and tap Generate.

YouTube audio is not downloaded (its terms do not allow it). Send the link if you like, then the audio file you are allowed to use; it is remembered for that link.

/video new – start over
/video status – progress
/video cancel – stop the current one
/video settings – your default settings
/video history – recent videos`;

module.exports = { HELP: HELP.replace(/<\/?b>/g, "") };
