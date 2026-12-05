#!/usr/bin/env python3
"""Builds the framed store screenshots + the Play feature graphic.

raw/*.png        straight simulator captures (xcrun simctl io <udid> screenshot),
                 iPhone 6.9" = 1320x2868
ios-6.9/         App Store, 1320x2868
android/         Google Play phone screenshots, 1080x1920 (Play allows at most
                 2:1, so the tall iPhone size can't be reused as-is)
android/feature-graphic.png   Play feature graphic, 1024x500 (required)

Each shot: brand-blue background, Arabic headline + line, the raw capture in
a phone bezel. Rendered by headless Chrome so Arabic shaping is exact, in the
app's own Cairo font.

    python3 apps/mobile/store/screenshots/frame.py

The scanner capture comes from a simulator (no camera); its camera area is
drawn as what a phone camera shows there: a product label with a barcode.
"""
import pathlib
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
RAW = HERE / "raw"
ROOT = HERE.parents[3]
FONTS = ROOT / "node_modules/@expo-google-fonts/cairo"
LOGO = ROOT / "apps/mobile/assets/images/logo-ar-white.png"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
RW, RH = 1320, 2868  # raw capture size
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

# out dir, canvas, device screen width, bezel, headline top, h1 px, line px
PROFILES = [
    dict(out="ios-6.9", w=1320, h=2868, device_w=1060, bezel=22, top=150, h1=118, p=54),
    dict(out="android", w=1080, h=1920, device_w=700, bezel=16, top=80, h1=84, p=40),
]

# Camera area of the scanner capture, in raw pixels: between the header and
# the manual-entry sheet.
CAM_TOP, CAM_BOTTOM = 330, 2205


def font_faces() -> str:
    return "".join(
        f"@font-face{{font-family:Cairo;font-weight:{wt};src:url('file://{FONTS}/{d}/Cairo_{d}.ttf')}}"
        for wt, d in [(500, "500Medium"), (700, "700Bold"), (900, "900Black")]
    )


FIT_SCRIPT = """<script>
// One line each: shrink a headline / line until it fits the width.
document.fonts.ready.then(() => {
  for (const el of document.querySelectorAll('.fit')) {
    let size = parseFloat(getComputedStyle(el).fontSize);
    while (el.scrollWidth > el.clientWidth && size > 24) el.style.fontSize = (size -= 2) + 'px';
  }
});
</script>"""


def barcode_svg() -> str:
    """An EAN-style barcode drawn from a fixed bar pattern."""
    pattern = "101" + "0001101011001100100110111101010001101100010101" + "01010" + \
        "1110010110011011011001000010101110010011101010000" + "101"
    x, bars, unit = 0, [], 7
    for bit in pattern:
        if bit == "1":
            bars.append(f'<rect x="{x}" y="0" width="{unit}" height="260" fill="#111"/>')
        x += unit
    return (
        f'<svg width="{x}" height="320" viewBox="0 0 {x} 320" xmlns="http://www.w3.org/2000/svg">'
        + "".join(bars)
        + f'<text x="{x/2}" y="310" font-family="Menlo, monospace" font-size="44" '
        f'text-anchor="middle" fill="#111" letter-spacing="6">6 221234 567893</text></svg>'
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


def page(prof: dict, raw: pathlib.Path, title: str, line: str, scanner: bool) -> str:
    W, H, dw, bz = prof["w"], prof["h"], prof["device_w"], prof["bezel"]
    dh = round(dw * RH / RW)
    k = dw / RW  # raw → device scale
    overlay = ""
    if scanner:
        overlay = (
            f'<div style="position:absolute;left:0;top:0;width:{RW}px;height:{RH}px;'
            f'transform:scale({k});transform-origin:0 0">{camera_scene()}</div>'
        )
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
{font_faces()}
html,body{{margin:0;width:{W}px;height:{H}px;overflow:hidden;background:{BLUE}}}
.head{{position:absolute;top:{prof['top']}px;left:{W*0.07}px;right:{W*0.07}px;direction:rtl;text-align:center;color:#fff;font-family:Cairo}}
h1{{margin:0;font-weight:900;font-size:{prof['h1']}px;line-height:1.25;white-space:nowrap}}
p{{margin:{prof['p']*0.2}px 0 0;font-weight:500;font-size:{prof['p']}px;line-height:1.4;color:rgba(255,255,255,.82);white-space:nowrap}}
.device{{position:absolute;left:{(W-dw)/2 - bz}px;top:{H - dh - 2*bz - round(24*W/1320)}px;
  width:{dw}px;height:{dh}px;padding:{bz}px;background:#0b0b10;border-radius:{136*k*1320/1060*0.8:.0f}px;
  box-shadow:0 {40*k:.0f}px {90*k:.0f}px rgba(0,0,0,.35)}}
.screen{{position:relative;width:{dw}px;height:{dh}px;border-radius:{114*k*1320/1060*0.8:.0f}px;overflow:hidden;background:#fff}}
.screen img{{display:block;width:{dw}px;height:{dh}px}}
</style></head><body>
<div class="head"><h1 class="fit">{title}</h1><p class="fit">{line}</p></div>
<div class="device"><div class="screen"><img src="file://{raw}">{overlay}</div></div>
{FIT_SCRIPT}
</body></html>"""


def feature_graphic() -> str:
    """Play feature graphic: logo + tagline on the right, home screen on the left."""
    W, H = 1024, 500
    dw, bz = 300, 9
    dh = round(dw * RH / RW)
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
{font_faces()}
html,body{{margin:0;width:{W}px;height:{H}px;overflow:hidden;background:{BLUE};font-family:Cairo}}
.copy{{position:absolute;right:64px;top:92px;width:560px;direction:rtl;text-align:right;color:#fff}}
.copy img{{height:150px;margin-bottom:-40px;margin-top:-50px;display:block;margin-right:0;margin-left:auto}}
h1{{margin:26px 0 0;font-weight:900;font-size:68px;line-height:1.2;white-space:nowrap}}
p{{margin:10px 0 0;font-weight:500;font-size:28px;color:rgba(255,255,255,.85);white-space:nowrap}}
.device{{position:absolute;left:80px;top:70px;width:{dw}px;height:{dh}px;padding:{bz}px;background:#0b0b10;
  border-radius:44px;transform:rotate(-6deg);box-shadow:0 20px 50px rgba(0,0,0,.35)}}
.screen{{width:{dw}px;height:{dh}px;border-radius:36px;overflow:hidden}}
.screen img{{display:block;width:{dw}px}}
</style></head><body>
<div class="device"><div class="screen"><img src="file://{RAW / '02-home.png'}"></div></div>
<div class="copy"><img src="file://{LOGO}"><h1 class="fit">بِع. تابِع. اربح.</h1>
<p class="fit">نظام كامل لمتجرك من موبايلك</p></div>
{FIT_SCRIPT}
</body></html>"""


def render(html_text: str, tmp: str, name: str, out: pathlib.Path, w: int, h: int) -> None:
    html = pathlib.Path(tmp) / f"{name}.html"
    html.write_text(html_text, encoding="utf-8")
    subprocess.run(
        [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars",
         "--allow-file-access-from-files", "--force-device-scale-factor=1",
         f"--window-size={w},{h}", f"--screenshot={out}", f"file://{html}"],
        check=True, capture_output=True,
    )
    print("wrote", out.relative_to(HERE))


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        for prof in PROFILES:
            out_dir = HERE / prof["out"]
            out_dir.mkdir(exist_ok=True)
            for old in out_dir.glob("*.png"):
                old.unlink()
            for i, (name, title, line) in enumerate(SHOTS, 1):
                out = out_dir / f"{i:02d}-{name.split('-', 1)[1]}.png"
                render(page(prof, RAW / f"{name}.png", title, line, name == "07-scanner"),
                       tmp, f"{prof['out']}-{name}", out, prof["w"], prof["h"])
        render(feature_graphic(), tmp, "feature", HERE / "android/feature-graphic.png", 1024, 500)


if __name__ == "__main__":
    main()
