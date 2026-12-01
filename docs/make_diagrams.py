from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE = Path(__file__).resolve().parent
ASSETS = BASE / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)

FONT_BODY = "C:/Windows/Fonts/msyh.ttc"
FONT_BOLD = "C:/Windows/Fonts/msyhbd.ttc"


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_BOLD if bold else FONT_BODY, size)


def rounded_box(draw, box, text, fill, outline, text_fill="#1F2937", size=34, bold=False):
    x1, y1, x2, y2 = box
    draw.rounded_rectangle(box, radius=18, fill=fill, outline=outline, width=4)
    draw.multiline_text(
        ((x1 + x2) // 2, (y1 + y2) // 2),
        text,
        font=font(size, bold),
        fill=text_fill,
        anchor="mm",
        align="center",
        spacing=10,
    )


def arrow(draw, start, end, color="#374151", width=5, head=16):
    draw.line([start, end], fill=color, width=width)
    x1, y1 = start
    x2, y2 = end
    dx, dy = x2 - x1, y2 - y1
    length = max((dx * dx + dy * dy) ** 0.5, 1)
    ux, uy = dx / length, dy / length
    px, py = -uy, ux
    p1 = (x2 - ux * head + px * head * 0.6, y2 - uy * head + py * head * 0.6)
    p2 = (x2 - ux * head - px * head * 0.6, y2 - uy * head - py * head * 0.6)
    draw.polygon([end, p1, p2], fill=color)


def label(draw, xy, text, size=22, color="#4B5563", anchor="mm"):
    draw.multiline_text(xy, text, font=font(size), fill=color, anchor=anchor, align="center", spacing=6)


def make_context():
    img = Image.new("RGB", (1800, 1050), "white")
    draw = ImageDraw.Draw(img)

    draw.text((900, 62), "软件工程全流程智能体工作台 · 系统上下文", font=font(42, True), fill="#1F2937", anchor="mm")

    blue_fill, blue_line = "#E8F1FB", "#2F5D8A"
    green_fill, green_line = "#EAF4E4", "#4F7A3A"
    orange_fill, orange_line = "#FCE9DD", "#B45F2E"
    gray_fill, gray_line = "#F3F4F6", "#4B5563"

    rounded_box(draw, (80, 260, 440, 400), "学生 / 项目成员", blue_fill, blue_line, size=30)
    rounded_box(draw, (80, 550, 440, 690), "教师 / 课程评审", blue_fill, blue_line, size=30)
    rounded_box(draw, (620, 260, 1030, 400), "Web 工作台\n阶段导航 · 文档编辑 · 图表", green_fill, green_line, size=28)
    rounded_box(draw, (620, 550, 1030, 690), "后端 API / 编排器\n门禁 · 上下文 · 版本 · 追溯", orange_fill, orange_line, size=27)
    rounded_box(draw, (1270, 200, 1700, 340), "LLM 服务\nOpenAI 兼容接口", gray_fill, gray_line, size=28)
    rounded_box(draw, (1270, 550, 1700, 690), "SQLite 数据库\n项目 · 产物 · 运行记录", gray_fill, gray_line, size=27)

    arrow(draw, (440, 330), (620, 330))
    label(draw, (530, 300), "浏览 / 编辑", 20)

    # 教师通过工作台查看与评审，不直接访问后端
    draw.line([(440, 620), (540, 620), (540, 380)], fill="#374151", width=5, joint="curve")
    arrow(draw, (540, 380), (620, 380))
    label(draw, (520, 535), "查看 / 评审", 20, anchor="rm")

    arrow(draw, (825, 400), (825, 550))
    label(draw, (920, 475), "REST / JSON", 20)

    arrow(draw, (1030, 620), (1270, 620))
    label(draw, (1150, 590), "读写", 20)

    arrow(draw, (1030, 330), (1270, 300))
    label(draw, (1135, 270), "提示词 / 上下文", 20)

    draw.text((900, 900), "人负责目标、约束与验收；Agent 负责起草、自检与增量修改。", font=font(24), fill="#6B7280", anchor="mm")

    path = ASSETS / "system_context.png"
    img.save(path)
    print(path)


def make_flow():
    img = Image.new("RGB", (2000, 1150), "white")
    draw = ImageDraw.Draw(img)
    draw.text((1000, 60), "软件工程阶段流程与回退机制", font=font(44, True), fill="#1F2937", anchor="mm")

    blue_fill, blue_line = "#E8F1FB", "#2F5D8A"
    green_fill, green_line = "#EAF4E4", "#4F7A3A"
    orange_fill, orange_line = "#FCE9DD", "#B45F2E"
    purple_fill, purple_line = "#F0EAF8", "#6B4C9A"

    stages = ["立项与可行性", "需求分析", "概要 / 详细设计", "测试", "部署与维护"]
    x_positions = [50, 430, 810, 1190, 1570]
    for i, (name, x) in enumerate(zip(stages, x_positions)):
        fill, line = (blue_fill, blue_line) if i < 2 else ((green_fill, green_line) if i < 4 else (purple_fill, purple_line))
        rounded_box(draw, (x, 200, x + 300, 340), f"阶段 {i}\n{name}", fill, line, size=26, bold=True)

    for i in range(4):
        arrow(draw, (x_positions[i] + 300, 270), (x_positions[i + 1], 270))

    # 设计阶段发现需求缺口，回到需求阶段
    feedback = [(960, 340), (960, 470), (580, 470), (580, 340)]
    draw.line(feedback, fill="#B45309", width=5, joint="curve")
    arrow(draw, (580, 380), (580, 340), color="#B45309")
    label(draw, (770, 505), "发现需求缺口 → 提问 → 回写需求", 23, "#B45309")

    # 变更流程
    change_boxes = [
        ("变更请求", 210, blue_fill, blue_line),
        ("影响分析\n追溯图 BFS", 610, orange_fill, orange_line),
        ("标记 stale", 1010, purple_fill, purple_line),
        ("增量重跑\n受影响阶段", 1410, green_fill, green_line),
    ]
    for text, x, fill, line in change_boxes:
        rounded_box(draw, (x, 680, x + 300, 820), text, fill, line, size=25, bold=True)

    for i in range(3):
        arrow(draw, (change_boxes[i][1] + 300, 750), (change_boxes[i + 1][1], 750))

    draw.line([(1560, 680), (1560, 600), (960, 600)], fill="#6B7280", width=4)
    arrow(draw, (1000, 600), (960, 600), color="#6B7280")
    label(draw, (1270, 575), "回到受影响阶段", 21, "#6B7280")

    draw.text(
        (1000, 950),
        "阶段门禁：上游批准后才能运行下游；有 blocking 问题必须先补充信息；\n"
        "批准后的版本是只读基线，修改与重跑都会产生新版本。",
        font=font(24),
        fill="#4B5563",
        anchor="mm",
        align="center",
        spacing=10,
    )

    path = ASSETS / "process_flow.png"
    img.save(path)
    print(path)


if __name__ == "__main__":
    make_context()
    make_flow()
