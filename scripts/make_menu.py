"""產生一張測試用的居酒屋菜單照片（直書、含角落小字規則）。"""
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT = "/mnt/c/Windows/Fonts/YuGothM.ttc"
out = sys.argv[1] if len(sys.argv) > 1 else "scripts/samples/menu.jpg"

W, H = 2400, 3200  # 模擬手機照片尺寸
img = Image.new("RGB", (W, H), "#f3ead6")
d = ImageDraw.Draw(img)
big, mid, small = (ImageFont.truetype(FONT, s) for s in (150, 88, 54))

d.text((W // 2, 160), "お品書き", font=big, fill="#2b1d0e", anchor="mt")
rows = [
    ("本日のおすすめ", None),
    ("◎ 寒ブリ刺し", "980円"), ("白子ポン酢", "880円"), ("あん肝", "780円"),
    ("焼き物", None),
    ("砂肝塩焼き", "420円"), ("ぼんじり（タレ）", "380円"), ("厚揚げ", "450円"),
    ("揚げ物", None),
    ("鶏の唐揚げ", "680円"), ("げそ天", "580円"),
    ("お食事", None),
    ("焼きおにぎり（2ヶ）", "480円"), ("〆の鯛茶漬け", "780円"),
    ("お飲み物", None),
    ("生ビール（中）", "650円"), ("ハイボール", "500円"), ("獺祭 純米大吟醸 一合", "1,200円"),
]
y = 420
for name, price in rows:
    if price is None:
        y += 30
        d.text((200, y), f"【{name}】", font=mid, fill="#8a1c1c")
        y += 130
    else:
        d.text((260, y), name, font=mid, fill="#2b1d0e")
        d.text((W - 220, y), price, font=mid, fill="#2b1d0e", anchor="ra")
        y += 120
d.text((W - 200, H - 300), "※表示価格は税抜です", font=small, fill="#444", anchor="ra")
d.text((W - 200, H - 220), "※お通し代 お一人様 500円を頂戴します", font=small, fill="#444", anchor="ra")
d.text((W - 200, H - 140), "※ワンドリンク制　L.O. 22:30", font=small, fill="#444", anchor="ra")

# 讓它更像照片：輕微旋轉、模糊
img = img.rotate(0.6, expand=False, fillcolor="#bcae90").filter(ImageFilter.GaussianBlur(1.2))
img.save(out, "JPEG", quality=92)
print(out)
