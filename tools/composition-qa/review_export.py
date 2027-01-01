"""Inspect a downloaded studio MP4. Usage: python review_export.py RUN COVER [OTHER_RUN]."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[2] / "docs/composition-verification"
run, cover = sys.argv[1:3]
folder = root / "runs" / run
frames = root / "frames" / run
frames.mkdir(exist_ok=True, parents=True)
video = folder / "output.mp4"


def capture(*args):
    return subprocess.check_output([str(a) for a in args])


def ffmpeg(*args):
    return capture("ffmpeg", "-hide_banner", "-v", "error", "-nostdin", *args)


def pcm(file):
    return np.frombuffer(ffmpeg("-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"), dtype="<f4")


def hashes(file):
    raw = ffmpeg("-i", file, "-map", "0:v:0", "-f", "framemd5", "-").decode()
    return [line.split(",")[-1].strip() for line in raw.splitlines() if line and line[0] != "#"]


def edge_alignment(preview, actual, box):
    """Translation of prominent edges in the encode relative to the preview."""
    x0, y0, x1, y1 = box
    def edges(image):
        gray = np.asarray(image.crop(box).convert("L"), dtype=np.float32)
        return np.abs(np.diff(gray, axis=0, prepend=gray[:1])) + np.abs(np.diff(gray, axis=1, prepend=gray[:, :1]))
    ref, output = edges(preview), edges(actual)
    radius = 4
    a = ref[radius:-radius:2, radius:-radius:2]
    if a.std() < .5:
        return None
    a = a - a.mean()
    best = (-1, 0, 0)
    for dy in range(-radius, radius+1):
        for dx in range(-radius, radius+1):
            b = output[radius+dy:y1-y0-radius+dy:2, radius+dx:x1-x0-radius+dx:2]
            b = b - b.mean()
            coeff = float((a*b).sum() / max(1, np.sqrt((a*a).sum()*(b*b).sum())))
            if coeff > best[0]:
                best = (coeff, dx, dy)
    return {"dx":best[1], "dy":best[2], "edgeCorrelation":round(best[0], 4)}


probe = json.loads(capture("ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", video))
vs = next(s for s in probe["streams"] if s["codec_type"] == "video")
av = next(s for s in probe["streams"] if s["codec_type"] == "audio")
duration = float(vs["duration"])
result = {"video": {k: vs.get(k) for k in ("codec_name", "profile", "width", "height", "pix_fmt", "color_range", "color_space", "color_transfer", "color_primaries", "avg_frame_rate", "start_time", "duration", "nb_frames", "bit_rate")},
          "audio": {k: av.get(k) for k in ("codec_name", "sample_rate", "channels", "start_time", "duration", "bit_rate")}}
result["sha256"] = hashlib.file_digest(video.open("rb"), "sha256").hexdigest()
original = pcm(root / "fixtures" / (cover + ".wav"))
encoded = pcm(video)
offsets = []
for t in (.25, duration / 2, duration - 1.5):
    start, margin, n = round(t * 16000), 1600, 16000
    reference = original[start:start+n].astype(float)
    window = encoded[start-margin:start+n+margin].astype(float)
    score = np.correlate(window, reference, mode="valid")
    at = int(np.argmax(score))
    confidence = score[at] / (np.linalg.norm(reference) * np.linalg.norm(window[at:at+n]))
    offsets.append({"time": t, "offsetSamplesAt16k": at-margin, "correlation": round(float(confidence), 6)})
result["audioAlignment"] = offsets
moments = [(0, "initial"), (.9,"wave"), (2.5,"moving"), (3.9,"settled"), (5.5,"verse"), (8.5,"chorus"), (11.5,"taper and authored music cue"), (15.5,"final chorus"), (duration-.5,"ending")]
if cover == "ember":
    moments = moments[:5] + [(19,"clean verse"), (32,"interval burst"), (38,"interval taper"), (57.5,"authored music cue"), (63,"ending")]
project = json.loads((folder / "project.json").read_text(encoding="utf8"))
snapshot_file = root / "preview" / cover / "project.json"
snapshot = json.loads(snapshot_file.read_text(encoding="utf8")) if snapshot_file.exists() else {}
visual_keys = ("composition", "introDuration", "posterColors", "lines", "analysis", "ambientSettings", "lyricSettings", "visualizerSettings", "hiddenLayers")
same_inputs = all(project.get(key) == snapshot.get(key) for key in visual_keys)
if cover in ("print", "ember"):
    moments[3] = (4, "settled")
rows = (len(moments)+2)//3
sheet = Image.new("RGB", (1080, rows*229), "#171717")
draw = ImageDraw.Draw(sheet)
previews = []
pairs = []
for idx, (t, label) in enumerate(moments):
    target = frames / (f"{t:06.2f}-" + label.replace(" ", "-") + ".png")
    ffmpeg("-y", "-ss", str(t), "-i", video, "-frames:v", "1", target)
    with Image.open(target) as im:
        im = im.convert("RGB")
        x, y = idx%3*360, idx//3*229
        sheet.paste(im.resize((360,202), Image.Resampling.LANCZOS), (x,y))
        draw.text((x+5,y+207), f"{t:g}s  {label}", fill="white")
        same = root/"preview"/cover/(f"{t:g}.png")
        if same_inputs and same.exists():
            with Image.open(same) as before:
                if before.size == im.size:
                    delta = np.abs(np.asarray(before.convert("RGB"), dtype="int16")-np.asarray(im))
                    metrics = {"time":t, "meanAbsoluteRGB8":round(float(delta.mean()),3),
                               "artInteriorMean":round(float(delta[230:690,1180:1660].mean()),3)}
                    if t >= 3.9:
                        metrics["artEdges"] = edge_alignment(before, im, (1110,190,1740,800))
                        metrics["titleEdges"] = edge_alignment(before, im, (1100,835,1740,975))
                        metrics["lyricEdges"] = edge_alignment(before, im, (145,345,970,775))
                    previews.append(metrics)
                    pairs.append((t,before.convert("RGB").resize((384,216), Image.Resampling.LANCZOS),
                                  im.resize((384,216),Image.Resampling.LANCZOS)))
sheet.save(frames/"contact.jpg", quality=93)
if pairs:
    comparison=Image.new("RGB",(768,240*len(pairs)),"#171717")
    text=ImageDraw.Draw(comparison)
    for i,(t,left,right) in enumerate(pairs):
        y=i*240
        comparison.paste(left,(0,y));comparison.paste(right,(384,y))
        text.text((5,y+219),f"{t:g}s  Studio",fill="white")
        text.text((389,y+219),f"{t:g}s  Decoded MP4",fill="white")
    comparison.save(frames/"preview-and-export.jpg",quality=92)
result["previewDifference"] = previews
result["matchesStudioVisualInputs"] = same_inputs
if len(sys.argv)>3:
    other = root / "runs" / sys.argv[3] / "output.mp4"
    left, right = hashes(video), hashes(other)
    errors = [i for i,(a,b) in enumerate(zip(left,right)) if a!=b]
    result["decodedComparison"] = {"other":sys.argv[3], "frames":[len(left),len(right)],
        "mismatches":len(errors)+abs(len(left)-len(right)), "firstMismatch":next(iter(errors),None),
        "identicalContainer":result["sha256"]==hashlib.file_digest(other.open("rb"),"sha256").hexdigest()}
(frames/"inspection.json").write_text(json.dumps(result, indent=2),encoding="utf8")
print(json.dumps(result,indent=2))
