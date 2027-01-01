"""Create original, reproducible cover and musical timing fixtures for the export worker."""
from pathlib import Path
import json
import math
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFont

root = Path("docs/composition-verification/fixtures")
root.mkdir(parents=True, exist_ok=True)
font = ImageFont.truetype("C:/Windows/Fonts/georgiab.ttf", 120)
for index, (name, duration) in enumerate([("palace", 20), ("print", 18), ("ember", 64)]):
    rng = np.random.default_rng(728 + index)
    size = 640
    if name == "print":
        noise = rng.normal(0, 39, (size, size, 1))
        im = Image.fromarray(np.clip(noise + [145, 139, 126], 0, 255).astype("uint8"))
        draw = ImageDraw.Draw(im)
        for x in range(-300, 600, 12):
            draw.arc((x, 105, x + 330, 590), 222, 340, fill=(82, 72, 61), width=2)
        draw.ellipse((451, 133, 515, 197), fill="#b33528")
    elif name == "palace":
        im = Image.new("RGB", (size, size), "#2c2110")
        draw = ImageDraw.Draw(im)
        for floor in range(0, 320, 20):
            draw.line((0, 410+floor, 640, 410+floor), fill="#705527")
        for x in range(-650, 1400, 90):
            draw.line((320, 350, x, 640), fill="#826633", width=2)
        for i in range(9):
            inset = int(307*(1-0.78**i))
            top = int(300*(1-0.78**i))
            bottom = 590-top//2
            w = max(4, 18-i)
            draw.arc((inset, top, 640-inset, 450-top//3), 180, 360, fill="#ba9448", width=w)
            for x in (inset, 640-inset-w):
                draw.rectangle((x, (top+450-top//3)//2, x+w, bottom), fill="#8c7038")
                draw.rectangle((x-5, bottom-8, x+w+5, bottom), fill="#c39d56")
        draw.ellipse((303, 201, 337, 235), fill="#f9ce75")
    else:
        im = Image.new("RGB", (size, size), "#090809")
        draw = ImageDraw.Draw(im)
        draw.text((320, 310), "EMBER", font=font, anchor="mm", fill="#dc2726")
    im.save(root / (name + ".png"))
    rate = 16000
    t = np.arange(rate * duration)/rate
    phase = np.mod(t, .5)
    notes = np.array([220, 261.63, 329.63, 293.66, 196, 246.94, 293.66, 329.63])
    freq = notes[(t*2).astype(int) % len(notes)] * (1 + index*.125)
    audio = .23*np.sin(2*np.pi*freq*phase)*np.exp(-6*phase)
    audio += .36*np.sin(2*np.pi*58*phase)*np.exp(-45*phase)
    with wave.open(str(root / (name + ".wav")), "wb") as out:
        out.setparams((1, 2, rate, 0, "NONE", ""))
        out.writeframes((audio*32760).astype("<i2").tobytes())
    rows = ([(3,"In the hall"),(5,"Under gold"),(7,"Carry me"),(9,"Through the light"),(11,"♫"),(14,"Carry me"),(16,"Through the light"),(18,"Home again")]
            if name != "ember" else [(3,"After rain"),(10,"Follow the night"),(25,"Silver steps"),(42,"Far from home"),(57,"♫"),(61,"Last light")])
    def stamp(s):
        return f"{int(s//60):02}:{s%60:05.2f}"
    with (root / (name+".lrc")).open("w", encoding="utf-8") as out:
        for s, line in rows:
            if name == "palace" and s in (7,14): out.write("[chorus]\n")
            words = line.split()
            out.write("["+stamp(s)+"]"+" ".join("<"+stamp(s+i*.35)+">"+w for i,w in enumerate(words))+"<"+stamp(s+len(words)*.35)+">\n")
            if name == "palace" and s in (9,16): out.write("[/chorus]\n")
