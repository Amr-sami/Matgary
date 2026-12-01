#!/usr/bin/env python3
"""Builds the framed App Store screenshots (iPhone 6.9", 1320x2868).

raw/*.png  — straight simulator captures (xcrun simctl io <udid> screenshot)
ios-6.9/   — framed output: brand-blue background, Arabic headline + line,
             the raw capture inside a phone bezel. Rendered by headless Chrome
             so Arabic shaping is exact, in the app's own Cairo font.

    python3 apps/mobile/store/screenshots/frame.py

The scanner capture comes from a simulator (no camera); its camera area is
drawn as what a phone camera shows there: a product label with a barcode.
"""
import pathlib
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
RAW = HERE / "raw"
OUT = HERE / "ios-6.9"
ROOT = HERE.parents[3]
FONTS = ROOT / "node_modules/@expo-google-fonts/cairo"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
W, H = 1320, 2868
BLUE = "#1203E3"

# Upload order. (raw file, headline, line under it)
SHOTS = [
    ("01-welcome", "كل متجرك من موبايلك", "مبيعات، مخزون، عملاء، أرباح وفريق"),
    ("02-home", "يومك كله في لمحة", "مبيعات اليوم والشهر وآخر الفواتير"),
    ("05-cashier", "بيع في ثواني", "كاش، إنستاباي، كارت أو آجل"),
    ("07-scanner", "امسح الباركود وبيع", "كاميرا موبايلك بقت كاشير"),
    ("06-ai-assistant", "اسأل مساعدك الذكي", "إجابات بالأرقام والرسومات عن متجرك"),
    ("03-inventory", "مخزونك تحت عينك", "تنبيه قبل ما المنتج يخلص"),
    ("04-analytics", "اعرف أرباحك بالظبط", "تقارير المبيعات والأرباح أول بأول"),
    ("08-customers", "عملاءك وحساباتهم", "تابع الآجل وأكتر العملاء شراءً"),
    ("09-receipt", "فاتورة PDF أو مطبوعة", "ابعتها للعميل أو اطبعها بلوتوث"),
    ("10-signup", "ابدأ في دقيقة", "سجّل متجرك وابدأ البيع على طول"),
]

DEVICE_W = 1060
BEZEL = 22
SCREEN_H = round(DEVICE_W * H / W)

# Camera area of the scanner capture, in raw pixels: between the header and
# the manual-entry sheet.
CAM_TOP, CAM_BOTTOM = 330, 2205


def barcode_svg() -> str:
    """An EAN-style barcode drawn from a fixed bar pattern."""
    pattern = "101" + "0001101011001100100110111101010001101100010101" + "01010" + \
        "1110010110011011011001000010101110010011101010000" + "101"
    x, bars, unit = 0, [], 7
    for bit in pattern:
        if bit == "1":
            bars.append(f'<rect x="{x}" y="0" width="{unit}" height="260" fill="#111"/>')
        x += unit
    digits = "6 221234 567893"
    return (
        f'<svg width="{x}" height="320" viewBox="0 0 {x} 320" xmlns="http://www.w3.org/2000/svg">'
        + "".join(bars)
        + f'<text x="{x/2}" y="310" font-family="Menlo, monospace" font-size="44" '
        f'text-anchor="middle" fill="#111" letter-spacing="6">{digits}</text></svg>'
    )


def camera_scene() -> str:
    top, h = CAM_TOP, CAM_BOTTOM - CAM_TOP
    return f"""
    <div style="position:absolute;left:0;right:0;top:{top}px;height:{h}px;background:#3a3631;overflow:hidden">
      <div style="position:absolute;left:150px;top:{h/2-470}px;width:1020px;height:940px;background:#e9e4da;border-radius:28px;transform:rotate(-4deg)">
        <div style="position:absolute;left:70px;right:70px;top:90px;font:700 76px Cairo;color:#1b1b1b;direction:rtl;text-align:right">كاسيو جي-شوك</div>
        <div style="position:absolute;left:70px;right:70px;top:200px;font:500 48px Cairo;color:#555;direction:rtl;text-align:right">ساعة رياضية · مقاومة للماء</div>
        <div style="position:absolute;left:50%;top:380px;transform:translateX(-50%);background:#fff;padding:40px 50px 24px;border-radius:12px">{barcode_svg()}</div>
      </div>
      <div style="position:absolute;left:170px;right:170px;top:{h/2-30}px;height:8px;background:#ff2d2d;border-radius:4px;box-shadow:0 0 24px #ff2d2d"></div>
    </div>"""


def page(raw: pathlib.Path, title: str, line: str, scanner: bool) -> str:
    font_faces = "".join(
        f"@font-face{{font-family:Cairo;font-weight:{wt};src:url('file://{FONTS}/{d}/Cairo_{d}.ttf')}}"
        for wt, d in [(500, "500Medium"), (700, "700Bold"), (900, "900Black")]
    )
    scale = DEVICE_W / W
    overlay = ""
    if scanner:
        overlay = (
            f'<div style="position:absolute;left:0;top:0;width:{W}px;height:{H}px;'
            f'transform:scale({scale});transform-origin:0 0">{camera_scene()}</div>'
        )
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
{font_faces}
html,body{{margin:0;width:{W}px;height:{H}px;overflow:hidden;background:{BLUE}}}
.head{{position:absolute;top:150px;left:90px;right:90px;direction:rtl;text-align:center;color:#fff;font-family:Cairo}}
h1{{margin:0;font-weight:900;font-size:118px;line-height:1.25;white-space:nowrap}}
p{{margin:10px 0 0;font-weight:500;font-size:54px;line-height:1.4;color:rgba(255,255,255,.82);white-space:nowrap}}
.device{{position:absolute;left:{(W-DEVICE_W)/2 - BEZEL}px;top:{H - SCREEN_H - 2*BEZEL - 24}px;
  width:{DEVICE_W}px;height:{SCREEN_H}px;padding:{BEZEL}px;background:#0b0b10;border-radius:136px;
  box-shadow:0 40px 90px rgba(0,0,0,.35)}}
.screen{{position:relative;width:{DEVICE_W}px;height:{SCREEN_H}px;border-radius:114px;overflow:hidden;background:#fff}}
.screen img{{display:block;width:{DEVICE_W}px;height:{SCREEN_H}px}}
</style></head><body>
<div class="head"><h1>{title}</h1><p>{line}</p></div>
<div class="device"><div class="screen"><img src="file://{raw}">{overlay}</div></div>
<script>
// One line each: shrink a headline / line until it fits the width.
document.fonts.ready.then(() => {{
  for (const el of document.querySelectorAll('.head h1, .head p')) {{
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth && size > 40) el.style.fontSize = (size -= 2) + 'px';
  }}
}});
</script>
</body></html>"""


def main() -> None:
    OUT.mkdir(exist_ok=True)
    for old in OUT.glob("*.png"):
        old.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        for i, (name, title, line) in enumerate(SHOTS, 1):
            html = pathlib.Path(tmp) / f"{name}.html"
            html.write_text(page(RAW / f"{name}.png", title, line, name == "07-scanner"), encoding="utf-8")
            out = OUT / f"{i:02d}-{name.split('-', 1)[1]}.png"
            subprocess.run(
                [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars",
                 "--allow-file-access-from-files", "--force-device-scale-factor=1",
                 f"--window-size={W},{H}", f"--screenshot={out}", f"file://{html}"],
                check=True, capture_output=True,
            )
            print("wrote", out.name)


if __name__ == "__main__":
    main()
