# -*- coding: utf-8 -*-
"""生成《软件工程全流程智能体工作台 需求分析说明书》DOCX。"""

from pathlib import Path
from typing import Iterable

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_ALIGN_VERTICAL, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

BASE = Path(__file__).resolve().parent
ASSETS = BASE / "assets"
OUTPUT = BASE / "软件工程全流程智能体工作台-需求分析说明书.docx"

BODY_FONT = "宋体"
HEAD_FONT = "黑体"
COVER_FONT = "微软雅黑"
BODY_SIZE = 10.5
TABLE_SIZE = 8.5

DARK = "1F3A5F"
MID = "2F5D8A"
LIGHT = "E8F1FB"
GRAY = "6B7280"
HEADER_FILL = "1F4E79"
ALT_FILL = "F2F6FA"


# ---------------------------------------------------------------------------
# 基础格式
# ---------------------------------------------------------------------------


def set_run_font(run, name: str, size: float, bold: bool = False, color: str | None = None):
    run.font.name = name
    run.font.size = Pt(size)
    run.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)
    rfonts.set(qn("w:eastAsia"), name)


def set_style_font(style, name: str, size: float, bold: bool = False, color: str = "000000"):
    style.font.name = name
    style.font.size = Pt(size)
    style.font.bold = bold
    style.font.color.rgb = RGBColor.from_string(color)
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)
    rfonts.set(qn("w:eastAsia"), name)


def set_cell_shading(cell, fill: str):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tc_pr.append(shd)


def set_cell_margins(cell, top=70, start=90, bottom=70, end=90):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for tag, value in (("w:top", top), ("w:start", start), ("w:bottom", bottom), ("w:end", end)):
        node = tc_mar.find(qn(tag))
        if node is None:
            node = OxmlElement(tag)
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def set_row_cant_split(row):
    tr_pr = row._tr.get_or_add_trPr()
    cant_split = OxmlElement("w:cantSplit")
    tr_pr.append(cant_split)


def set_table_borders(table, color="BFC9D4", size=4):
    tbl_pr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), str(size))
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)
        borders.append(element)
    tbl_pr.append(borders)


def remove_table_borders(table):
    tbl_pr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:val"), "nil")
        borders.append(element)
    tbl_pr.append(borders)


def add_bottom_border(paragraph, color=MID, size=8):
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), str(size))
    bottom.set(qn("w:space"), "4")
    bottom.set(qn("w:color"), color)
    p_bdr.append(bottom)
    p_pr.append(p_bdr)


def add_field(paragraph, instruction: str):
    run = paragraph.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    run._r.append(fld_begin)

    run = paragraph.add_run()
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = f" {instruction} "
    run._r.append(instr)

    run = paragraph.add_run()
    fld_sep = OxmlElement("w:fldChar")
    fld_sep.set(qn("w:fldCharType"), "separate")
    run._r.append(fld_sep)

    run = paragraph.add_run("1")
    set_run_font(run, BODY_FONT, 9, color=GRAY)

    run = paragraph.add_run()
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_end)


def add_page_number_footer(section):
    footer = section.footer
    paragraph = footer.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run("第 ")
    set_run_font(run, BODY_FONT, 9, color=GRAY)
    add_field(paragraph, "PAGE")
    run = paragraph.add_run(" 页 / 共 ")
    set_run_font(run, BODY_FONT, 9, color=GRAY)
    add_field(paragraph, "NUMPAGES")
    run = paragraph.add_run(" 页")
    set_run_font(run, BODY_FONT, 9, color=GRAY)


def add_header(section):
    header = section.header
    paragraph = header.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = paragraph.add_run("软件工程全流程智能体工作台 · 需求分析说明书")
    set_run_font(run, BODY_FONT, 9, color=GRAY)
    add_bottom_border(paragraph, color="D1D5DB", size=4)


def add_heading_cn(doc: Document, text: str, level: int, page_break: bool = False):
    if page_break:
        doc.add_page_break()
    style_name = f"Heading {level}"
    paragraph = doc.add_paragraph(style=style_name)
    paragraph.paragraph_format.keep_with_next = True
    if level == 1:
        paragraph.paragraph_format.space_before = Pt(14)
        paragraph.paragraph_format.space_after = Pt(8)
        add_bottom_border(paragraph, color=MID, size=6)
    elif level == 2:
        paragraph.paragraph_format.space_before = Pt(10)
        paragraph.paragraph_format.space_after = Pt(4)
    else:
        paragraph.paragraph_format.space_before = Pt(8)
        paragraph.paragraph_format.space_after = Pt(3)
    run = paragraph.add_run(text)
    size = {1: 16, 2: 13, 3: 11.5}[level]
    set_run_font(run, HEAD_FONT, size, bold=True, color=DARK if level == 1 else "1F2937")
    return paragraph


def add_body(doc: Document, text: str, indent: bool = True, space_after: float = 3):
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.line_spacing = 1.5
    paragraph.paragraph_format.space_after = Pt(space_after)
    if indent:
        paragraph.paragraph_format.first_line_indent = Cm(0.74)
    run = paragraph.add_run(text)
    set_run_font(run, BODY_FONT, BODY_SIZE)
    return paragraph


def add_bullet(doc: Document, text: str, level: int = 0):
    paragraph = doc.add_paragraph(style="List Bullet")
    paragraph.paragraph_format.line_spacing = 1.35
    paragraph.paragraph_format.space_after = Pt(2)
    paragraph.paragraph_format.left_indent = Cm(0.74 + level * 0.6)
    run = paragraph.add_run(text)
    set_run_font(run, BODY_FONT, BODY_SIZE)
    return paragraph


def add_numbered(doc: Document, text: str):
    paragraph = doc.add_paragraph(style="List Number")
    paragraph.paragraph_format.line_spacing = 1.35
    paragraph.paragraph_format.space_after = Pt(2)
    paragraph.paragraph_format.left_indent = Cm(0.74)
    run = paragraph.add_run(text)
    set_run_font(run, BODY_FONT, BODY_SIZE)
    return paragraph


def add_caption(doc: Document, text: str):
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(2)
    paragraph.paragraph_format.space_after = Pt(8)
    run = paragraph.add_run(text)
    set_run_font(run, BODY_FONT, 9, color=GRAY)
    return paragraph


def add_picture(doc: Document, path: Path, caption: str, width_cm: float = 15.0):
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(4)
    paragraph.paragraph_format.space_after = Pt(2)
    paragraph.add_run().add_picture(str(path), width=Cm(width_cm))
    add_caption(doc, caption)


def add_table(
    doc: Document,
    headers: list[str],
    rows: Iterable[Iterable[str]],
    widths: list[float],
    font_size: float = TABLE_SIZE,
    header_fill: str = HEADER_FILL,
    first_col_bold: bool = False,
    keep_together: bool = False,
):
    row_list = [list(row) for row in rows]
    table = doc.add_table(rows=1, cols=len(headers))
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    set_table_borders(table)

    header_row = table.rows[0]
    set_repeat_table_header(header_row)
    set_row_cant_split(header_row)
    for index, header in enumerate(headers):
        cell = header_row.cells[index]
        cell.width = Cm(widths[index])
        set_cell_shading(cell, header_fill)
        set_cell_margins(cell)
        cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        paragraph = cell.paragraphs[0]
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        paragraph.paragraph_format.space_after = Pt(0)
        paragraph.paragraph_format.line_spacing = 1.0
        paragraph.paragraph_format.keep_with_next = keep_together
        run = paragraph.add_run(header)
        set_run_font(run, HEAD_FONT, font_size, bold=True, color="FFFFFF")

    for row_index, row in enumerate(row_list):
        cells = table.add_row().cells
        set_row_cant_split(table.rows[-1])
        for index, value in enumerate(row):
            cell = cells[index]
            cell.width = Cm(widths[index])
            set_cell_margins(cell)
            cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
            if row_index % 2 == 1:
                set_cell_shading(cell, ALT_FILL)
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.15
            paragraph.paragraph_format.keep_with_next = (
                keep_together and row_index < len(row_list) - 1
            )
            if index == 0:
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            run = paragraph.add_run(str(value))
            set_run_font(
                run,
                BODY_FONT,
                font_size,
                bold=(first_col_bold and index == 0),
                color="1F2937",
            )

    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return table


def add_kv_table(doc: Document, rows: list[tuple[str, str]], widths=(4.0, 9.6)):
    table = doc.add_table(rows=0, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    remove_table_borders(table)
    for key, value in rows:
        cells = table.add_row().cells
        cells[0].width = Cm(widths[0])
        cells[1].width = Cm(widths[1])
        for index, text in enumerate((key, value)):
            paragraph = cells[index].paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(4)
            run = paragraph.add_run(text)
            set_run_font(run, BODY_FONT, 11, bold=index == 0, color=DARK if index == 0 else "374151")
    return table


# ---------------------------------------------------------------------------
# 文档初始化
# ---------------------------------------------------------------------------


def build_document() -> Document:
    doc = Document()

    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.5)
    section.bottom_margin = Cm(2.3)
    section.left_margin = Cm(2.8)
    section.right_margin = Cm(2.8)
    section.header_distance = Cm(1.2)
    section.footer_distance = Cm(1.2)
    section.different_first_page_header_footer = True

    normal = doc.styles["Normal"]
    set_style_font(normal, BODY_FONT, BODY_SIZE)
    normal.paragraph_format.line_spacing = 1.5
    normal.paragraph_format.space_after = Pt(3)

    for level, size in ((1, 16), (2, 13), (3, 11.5)):
        style = doc.styles[f"Heading {level}"]
        set_style_font(style, HEAD_FONT, size, bold=True, color=DARK)
        style.paragraph_format.keep_with_next = True

    add_header(section)
    add_page_number_footer(section)

    return doc


# ---------------------------------------------------------------------------
# 封面、修订记录、目录
# ---------------------------------------------------------------------------


def add_cover(doc: Document):
    for _ in range(4):
        doc.add_paragraph()

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("软件工程全流程智能体工作台")
    set_run_font(run, COVER_FONT, 26, bold=True, color=DARK)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(10)
    run = p.add_run("需求分析说明书")
    set_run_font(run, COVER_FONT, 22, bold=True, color=MID)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    run = p.add_run("Software Engineering Agent Workbench — Software Requirements Specification")
    set_run_font(run, "Times New Roman", 10.5, color=GRAY)

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(16)
    add_bottom_border(p, color=MID, size=8)

    add_kv_table(
        doc,
        [
            ("课程名称", "软件工程"),
            ("项目名称", "软件工程全流程智能体工作台"),
            ("文档版本", "V1.0"),
            ("编制单位", "计算机 241 项目组"),
            ("编制日期", "2026 年 11 月 17 日"),
            ("文档状态", "需求基线（后端 MVP 已实现，前端与导出能力迭代中）"),
        ],
    )

    for _ in range(3):
        doc.add_paragraph()

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("本文件用于指导设计、开发、测试与课程验收，也可作为后续迭代的需求基线。")
    set_run_font(run, BODY_FONT, 9, color=GRAY)

    doc.add_page_break()


def add_revision_and_toc(doc: Document):
    add_heading_cn(doc, "文档修订记录", 1)
    add_table(
        doc,
        ["版本", "日期", "修改人", "修改说明"],
        [
            ("V1.0", "2026-11-17", "项目组", "初稿：系统级需求、接口、数据、用例与验收标准"),
        ],
        widths=[2.0, 3.0, 3.0, 7.0],
        font_size=9,
    )

    add_body(
        doc,
        "本文档是 V1.0 需求基线。后续如调整功能范围、优先级或验收标准，应在本表登记版本、日期和修改说明；已批准的阶段产物不随本文档自动变化，需通过变更流程处理。",
        indent=False,
    )
    add_body(
        doc,
        "文档中的“已实现”以当前后端 MVP 的代码和自动化测试为准；“待开发”表示已纳入需求但尚未完成，不应当作已交付能力。",
        indent=False,
    )

    doc.add_page_break()
    add_heading_cn(doc, "目录", 1)
    add_body(
        doc,
        "本目录按章节顺序排列；页码见页脚。带“★”的章节为本版本重点。",
        indent=False,
        space_after=6,
    )

    toc = [
        (0, "1  引言"),
        (1, "1.1  编写目的"),
        (1, "1.2  项目背景"),
        (1, "1.3  文档范围"),
        (1, "1.4  术语与缩写"),
        (1, "1.5  参考资料"),
        (1, "1.6  读者对象"),
        (0, "2  项目概述"),
        (1, "2.1  产品定位"),
        (1, "2.2  产品目标"),
        (1, "2.3  用户角色"),
        (1, "2.4  运行环境"),
        (1, "2.5  约束与假设"),
        (1, "2.6  系统边界"),
        (1, "2.7  与通用 AI 写作工具的区别"),
        (0, "3  总体业务流程 ★"),
        (1, "3.1  流程概览"),
        (1, "3.2  阶段定义"),
        (1, "3.3  阶段状态机"),
        (1, "3.4  核心业务规则"),
        (0, "4  功能需求 ★"),
        (1, "4.1  项目管理"),
        (1, "4.2  阶段流程与门禁"),
        (1, "4.3  智能体与上下文"),
        (1, "4.4  文档与图表"),
        (1, "4.5  问答与需求补充"),
        (1, "4.6  评审"),
        (1, "4.7  追溯与变更"),
        (1, "4.8  导出"),
        (1, "4.9  配置与运行"),
        (1, "4.10  前端工作台"),
        (0, "5  非功能需求"),
        (0, "6  数据需求"),
        (1, "6.1  数据实体"),
        (1, "6.2  实体关系"),
        (1, "6.3  数据约束"),
        (1, "6.4  数据字典"),
        (0, "7  接口需求"),
        (1, "7.1  用户界面"),
        (1, "7.2  REST API"),
        (1, "7.3  LLM 接口"),
        (1, "7.4  导出接口"),
        (1, "7.5  错误模型"),
        (0, "8  用例分析 ★"),
        (1, "8.1  参与者"),
        (1, "8.2  用例清单"),
        (1, "8.3  核心用例描述"),
        (0, "9  需求追踪与验收"),
        (0, "10  风险与应对"),
        (0, "11  结论与后续迭代"),
        (0, "附录 A  需求优先级说明"),
        (0, "附录 B  参考资料"),
    ]

    for level, text in toc:
        paragraph = doc.add_paragraph()
        paragraph.paragraph_format.space_after = Pt(0)
        paragraph.paragraph_format.line_spacing = 0.95
        if level == 1:
            paragraph.paragraph_format.left_indent = Cm(0.75)
        run = paragraph.add_run(text)
        set_run_font(
            run,
            HEAD_FONT if level == 0 else BODY_FONT,
            9.0 if level == 0 else 8.5,
            bold=level == 0,
            color=DARK if level == 0 else "374151",
        )

    doc.add_page_break()


# ---------------------------------------------------------------------------
# 正文
# ---------------------------------------------------------------------------


def add_introduction(doc: Document):
    add_heading_cn(doc, "1  引言", 1)

    add_heading_cn(doc, "1.1  编写目的", 2)
    add_body(
        doc,
        "本文档定义“软件工程全流程智能体工作台”的需求基线，说明系统的目标、用户角色、业务流程、功能需求、非功能需求、数据与接口约束、用例和验收标准。它用于指导后续的概要设计、详细设计、编码、测试和课程验收，也可作为迭代开发时判断“需求是否完成”的依据。",
    )
    add_body(
        doc,
        "本文档面向课程项目，不追求生产级的高可用与多租户能力；重点是完整、可演示、可追溯，能够把课堂上的软件工程流程用智能体串起来。",
    )

    add_heading_cn(doc, "1.2  项目背景", 2)
    add_body(
        doc,
        "软件工程课程通常按“立项—需求—设计—编码—测试—维护”组织教学。学生在真实项目中经常遇到三个问题：文档和图表分散、阶段之间缺少衔接、需求变更后下游产物不同步。大模型可以快速生成文字，但一次性生成的文档往往模板化、互相矛盾，也无法回答“这份文档基于哪一版需求、为什么这样设计”。",
    )
    add_body(
        doc,
        "本项目把每个阶段做成一个有明确输入输出的智能体，并用阶段门禁、结构化产物、追溯边和变更影响分析把它们串起来。系统不追求“一键生成完美文档”，而是追求“生成—修改—评审—追溯”的闭环：人负责目标、约束和验收，Agent 负责起草、自检和增量修改。",
    )

    add_heading_cn(doc, "1.3  文档范围", 2)
    add_body(doc, "本版本覆盖以下范围：", indent=False)
    for text in [
        "系统级需求：项目管理、五阶段流程、智能体协作、文档与图表、问答补充、评审、追溯与变更、导出、配置运行。",
        "后端 MVP 已实现的 REST API 与数据模型。",
        "前端工作台、真实 LLM 评审、DOCX/PDF 导出等后续迭代的需求，以 P1/P2 优先级纳入。",
    ]:
        add_bullet(doc, text)

    add_body(doc, "本版本不覆盖以下范围：", indent=False)
    for text in [
        "通用低代码平台、拖拽式 UML 建模器、多人实时协同。",
        "生产级权限体系、多租户、计费、审计合规。",
        "自动部署、代码执行、真实支付等外部系统集成。",
        "模型训练与微调；本系统只调用现有 LLM 服务。",
    ]:
        add_bullet(doc, text)

    add_heading_cn(doc, "1.4  术语与缩写", 2)
    add_table(
        doc,
        ["术语/缩写", "说明"],
        [
            ("Agent / 智能体", "在某一阶段承担特定职责的模型调用单元，有固定输入、输出和自检规则。"),
            ("阶段门禁", "阶段进入下一阶段的准入条件，例如上游已批准、无阻塞问题、无高优先级评审问题。"),
            ("产物（Artifact）", "阶段产出的文档或图表，如 SRS、设计说明书、测试计划。"),
            ("产物版本", "同一产物的一次不可变快照；批准后的版本作为只读基线。"),
            ("追溯边（TraceLink）", "两个工程节点之间的关系，如“设计实现需求”“测试验证需求”。"),
            ("stale", "上游变更后，下游产物仍基于旧版本的状态；需要提示用户增量更新。"),
            ("blocking question", "阻塞问题；未回答前不能继续生成或批准。"),
            ("Mock 模式", "不调用外部模型、用确定性模板生成阶段产物的模式，用于演示和自动化测试。"),
            ("SRS", "Software Requirements Specification，需求规格说明书。"),
            ("FR / NFR", "Functional Requirement（功能需求）/ Non-Functional Requirement（非功能需求）。"),
            ("UC", "Use Case，用例。"),
            ("ADR", "Architecture Decision Record，架构决策记录。"),
        ],
        widths=[4.0, 11.2],
        font_size=9,
    )

    add_heading_cn(doc, "1.5  参考资料", 2)
    for text in [
        "郑建华老师转发的文章：《从 OpenAI 和 Anthropic 的研究看软件工程走向》。",
        "本项目《软件工程全流程智能体工作台——实施方案 v0.1》。",
        "本项目后端实现说明：backend/README.md。",
        "OpenAI / Anthropic 关于 agentic engineering、harness 与长任务智能体的公开研究资料。",
    ]:
        add_bullet(doc, text)

    add_heading_cn(doc, "1.6  读者对象", 2)
    add_table(
        doc,
        ["读者", "关注内容"],
        [
            ("课程教师/评审", "需求是否完整、流程是否符合软件工程规范、是否有可验证的验收标准。"),
            ("项目组成员", "要做什么、做到什么程度、各阶段输入输出是什么。"),
            ("开发人员", "API、数据模型、状态机、错误码和边界条件。"),
            ("测试人员", "验收标准、异常场景、需求追踪矩阵。"),
            ("后续维护者", "需求变更的影响范围、版本和追溯关系。"),
        ],
        widths=[3.8, 11.4],
        font_size=9,
    )


def add_overview(doc: Document):
    add_heading_cn(doc, "2  项目概述", 1)

    add_heading_cn(doc, "2.1  产品定位", 2)
    add_body(
        doc,
        "“软件工程全流程智能体工作台”是一个面向课程项目的 Web 系统。它把软件工程的五个阶段做成可执行的智能体流水线，为每个阶段提供文档与图表起草、人工补充、评审、版本和追溯能力。它不是通用写作工具，也不是替代人的“自动软件工厂”，而是一个让人和 Agent 在明确流程下协作的工作台。",
    )

    add_heading_cn(doc, "2.2  产品目标", 2)
    add_table(
        doc,
        ["编号", "目标", "可验证结果"],
        [
            ("G-001", "把课堂软件工程流程串成可执行流程", "从项目简报可以走到测试文档，阶段顺序和门禁可演示。"),
            ("G-002", "各阶段文档图表可撰写、可修改", "文档按块编辑，图表可改源码，支持版本、diff、恢复。"),
            ("G-003", "每个 Agent 接收上游输出和当前输入", "每次运行保存输入快照，能说清产物基于哪版上游和哪些补充。"),
            ("G-004", "设计/测试发现需求缺口可回写", "出现 blocking 问题，回答后可重跑，需求版本可升级。"),
            ("G-005", "变更可追溯、可增量更新", "变更请求生成影响清单，受影响阶段标记 stale。"),
            ("G-006", "能换项目演示，不是脚本化表演", "至少 3 个不同项目可跑通核心流程。"),
        ],
        widths=[1.6, 7.0, 6.6],
        font_size=8.8,
    )

    add_heading_cn(doc, "2.3  用户角色", 2)
    add_table(
        doc,
        ["角色", "职责", "主要诉求"],
        [
            ("学生/项目成员", "创建项目、运行阶段、补充信息、编辑文档、发起变更", "快速得到可修改的初稿，过程可解释。"),
            ("课程教师/评审", "查看阶段进度、文档、图表、追溯矩阵和过程记录", "能判断过程是否规范、产物是否一致。"),
            ("系统管理员（可选）", "配置模型、查看运行日志、清理数据", "系统可维护、成本可控。"),
        ],
        widths=[3.2, 7.2, 4.8],
        font_size=9,
    )

    add_heading_cn(doc, "2.4  运行环境", 2)
    add_table(
        doc,
        ["层面", "要求"],
        [
            ("客户端", "Chrome / Edge 最近两个大版本；支持 1366×768 及以上分辨率。"),
            ("服务端", "Node.js 24+；Fastify 5；TypeScript；单机可运行。"),
            ("数据库", "SQLite（node:sqlite）；后续可替换 PostgreSQL。"),
            ("模型服务", "OpenAI 兼容接口，可接 DeepSeek / Qwen / OpenAI 等；Mock 模式不依赖网络。"),
            ("网络", "本地或校园内网；模型调用需要外网或校内代理。"),
            ("部署", "本地 npm 启动；后续可用 Docker 或内网服务器。"),
        ],
        widths=[3.2, 12.0],
        font_size=9,
    )

    add_heading_cn(doc, "2.5  约束与假设", 2)
    for text in [
        "课程项目周期有限，优先保证核心流程完整，再扩展编码、部署和多人协作。",
        "MVP 以单用户为主，暂不做登录、权限和多租户；所有项目数据存放在本地 SQLite。",
        "默认使用中文文档；技术名词、ID 和 API 路径保留英文。",
        "模型输出存在不确定性，系统必须通过 Schema 校验、评审和人工门禁兜底。",
        "演示环境可能没有外网，因此必须支持 Mock 模式和录屏兜底。",
        "文档图表以 Mermaid/PlantUML 源码为主，不做拖拽式建模器。",
    ]:
        add_bullet(doc, text)

    add_heading_cn(doc, "2.6  系统边界", 2)
    add_body(
        doc,
        "系统内部负责：项目与阶段管理、Agent 调用与上下文拼装、文档/图表结构化存储、问题与评审、追溯与变更、导出。系统外部负责：LLM 推理服务、课程文档模板、浏览器、操作系统文件系统。系统不直接执行代码、不接入真实支付、不替代课程平台。",
    )
    add_picture(doc, ASSETS / "system_context.png", "图 2-1  系统上下文图", width_cm=15.0)

    add_heading_cn(doc, "2.7  与通用 AI 写作工具的区别", 2)
    add_table(
        doc,
        ["维度", "通用 AI 写作工具", "本系统"],
        [
            ("过程", "一次性对话生成", "五阶段状态机，有门禁、回退和失败状态"),
            ("产物", "一段 Markdown 文本", "结构化文档块 + 图表源码 + 版本"),
            ("修改", "重新生成全文", "按块局部修改、diff、恢复、人工块保护"),
            ("变更", "重新问一遍", "追溯图影响分析，标记 stale，增量重跑"),
            ("追溯", "通常没有", "需求—设计—接口—测试的追溯矩阵"),
        ],
        widths=[2.4, 5.8, 7.0],
        font_size=9,
    )


def add_process(doc: Document):
    add_heading_cn(doc, "3  总体业务流程", 1)

    add_heading_cn(doc, "3.1  流程概览", 2)
    add_body(
        doc,
        "系统按五个阶段组织：立项与可行性、需求分析、概要/详细设计、测试、部署与维护。阶段之间不是简单的单向瀑布：设计或测试阶段发现需求缺口时，可以发起补充问题，回写需求后重新运行；变更请求则先做影响分析，再把受影响的阶段标记为 stale，由用户选择增量重跑。",
    )
    add_picture(doc, ASSETS / "process_flow.png", "图 3-1  阶段流程与回退机制", width_cm=15.2)

    add_heading_cn(doc, "3.2  阶段定义", 2)
    add_table(
        doc,
        ["阶段", "目标", "主要产物", "阶段门禁"],
        [
            ("0 立项与可行性", "明确目标、范围、约束和风险", "可行性分析报告、系统上下文图、风险清单", "目标/范围/约束确认"),
            ("1 需求分析", "把目标转成可测试的需求和用例", "SRS、用例图、领域类图、验收标准", "每条 FR 可测试；用例有异常场景"),
            ("2 概要/详细设计", "把需求转成可实现的设计", "设计说明书、架构图、ER 图、时序图、API 清单", "P0 需求有设计落点；关键场景时序闭合"),
            ("3 测试", "验证需求和设计", "测试计划、测试用例、覆盖矩阵、缺陷模板", "P0 需求至少一个用例；高优先级问题为 0"),
            ("4 部署与维护", "形成可运行的部署和变更方案", "部署手册、运维手册、回滚方案、部署图", "部署步骤可执行；有回滚和监控"),
        ],
        widths=[2.8, 4.2, 5.4, 4.2],
        font_size=8.8,
    )

    add_heading_cn(doc, "3.3  阶段状态机", 2)
    add_table(
        doc,
        ["状态", "含义", "进入条件", "离开条件"],
        [
            ("not_started", "未开始", "项目创建时", "点击运行或上游批准"),
            ("ready", "信息已补齐，待运行", "阻塞问题回答完", "运行阶段"),
            ("running", "正在生成", "调用 Agent", "生成成功或失败"),
            ("awaiting_answers", "等待补充信息", "Agent 输出 blocking 问题", "问题回答完"),
            ("awaiting_approval", "待人工批准", "生成成功且无 blocking 问题", "批准或重跑"),
            ("approved", "已批准基线", "人工批准且无高优先级问题", "上游变更或主动重跑"),
            ("stale", "基于旧版上游", "上游批准新版本或应用变更", "增量重跑并重新批准"),
            ("failed", "运行失败", "Agent/校验/网络异常", "重试"),
        ],
        widths=[3.0, 4.6, 4.4, 4.2],
        font_size=8.6,
    )

    add_heading_cn(doc, "3.4  核心业务规则", 2)
    add_table(
        doc,
        ["编号", "规则", "说明"],
        [
            ("BR-001", "上游批准后才能运行下游", "例如需求未批准时，设计运行返回 409 UPSTREAM_NOT_APPROVED。"),
            ("BR-002", "阻塞问题未回答不能继续", "运行和批准都会检查 blocking question。"),
            ("BR-003", "批准版本不可变", "批准后作为只读基线，任何修改创建新版本。"),
            ("BR-004", "高优先级评审问题阻断批准", "需求无设计落点、需求无测试覆盖等属于 high。"),
            ("BR-005", "人工修改优先保留", "重跑时按块 ID 保留 origin=human 的块，并提示保留数量。"),
            ("BR-006", "变更默认不自动重写", "应用变更只标记 stale，由用户确认后增量重跑。"),
            ("BR-007", "需求/设计/测试 ID 唯一", "FR、NFR、UC、MOD、API、TC 等 ID 在项目内唯一。"),
            ("BR-008", "Agent 输出必须通过 Schema", "不合法输出不写入数据库，运行标记失败。"),
            ("BR-009", "模型密钥只在服务端", "前端不得接触 API Key；日志不打印密钥。"),
            ("BR-010", "无模型时可降级 Mock", "没有 API Key 或演示网络不稳定时仍能跑通流程。"),
        ],
        widths=[1.8, 5.2, 8.2],
        font_size=8.6,
    )


def add_functional_requirements(doc: Document):
    add_heading_cn(doc, "4  功能需求", 1)
    add_body(
        doc,
        "优先级定义：P0 为 MVP 必须完成；P1 为课程演示增强；P2 为后续迭代。每条需求都有唯一编号，供设计、测试和变更追溯使用。",
    )

    groups = [
        (
            "4.1  项目管理",
            [
                ("FR-001", "创建项目", "输入项目名称、一句话描述、目标、约束和术语表，系统自动创建五个阶段。", "P0", "创建成功返回项目 ID 和阶段列表。"),
                ("FR-002", "项目列表与详情", "查看项目列表、阶段进度、产物数量、待回答问题数量。", "P0", "项目详情包含 5 个阶段和进度百分比。"),
                ("FR-003", "修改项目简报", "允许修改名称、目标、约束和术语表，修改后下游阶段提示可能过期。", "P1", "修改成功且返回新详情。"),
                ("FR-004", "删除项目", "删除项目及其阶段、产物、版本、问题、追溯边、运行记录。", "P2", "删除后相关数据不可查询。"),
                ("FR-005", "自动初始化阶段", "按固定顺序创建立项、需求、设计、测试、部署五个阶段。", "P0", "阶段顺序和标题与定义一致。"),
            ],
        ),
        (
            "4.2  阶段流程与门禁",
            [
                ("FR-010", "查看阶段详情", "展示阶段状态、产物、问题、评审、追溯边、最近一次运行和是否可运行。", "P0", "详情包含 canRun、missingUpstream、openBlockingQuestions。"),
                ("FR-011", "运行阶段", "调用对应 Agent，生成本阶段文档和图表，并保存运行记录。", "P0", "返回 run、产物、问题、评审和阶段状态。"),
                ("FR-012", "上游门禁", "上游阶段未批准时拒绝运行下游，返回具体缺失阶段。", "P0", "返回 409 和 missingUpstream 列表。"),
                ("FR-013", "批准阶段", "人工确认产物后批准，批准后产物成为只读基线。", "P0", "阶段状态变为 approved。"),
                ("FR-014", "阶段状态机", "按定义维护 8 个状态：not_started、ready、running、awaiting_answers、awaiting_approval、approved、stale、failed。", "P0", "非法状态转换被拒绝。"),
                ("FR-015", "下游 stale 标记", "上游批准新版本后，已有产物的下游阶段标记 stale。", "P0", "下游阶段状态变为 stale，不自动重写。"),
                ("FR-016", "失败与重试", "Agent 或校验失败时记录错误，阶段置为 failed，可重新运行。", "P1", "运行记录包含 error，重试可恢复。"),
            ],
        ),
        (
            "4.3  智能体与上下文",
            [
                ("FR-020", "阶段主智能体", "每个阶段有独立的主智能体，负责该阶段文档和图表起草。", "P0", "五个阶段均有对应 Agent 或明确未实现提示。"),
                ("FR-021", "上下文拼装", "把项目简报、已批准上游产物、本轮问答/指令、阶段模板拼成输入。", "P0", "运行记录能看到完整输入快照。"),
                ("FR-022", "输入快照", "每次运行保存项目、上游版本、人工补充和阶段配置。", "P0", "GET /api/runs/:id 可回放输入。"),
                ("FR-023", "Mock/真实 LLM 切换", "支持 mock 和 OpenAI 兼容模式；缺少 Key 时自动降级 mock。", "P0", "健康检查返回当前模式。"),
                ("FR-024", "输出归一化与校验", "对模型输出补 ID、去重、补默认字段，并用 Zod Schema 校验。", "P0", "不合法输出不写入数据库。"),
                ("FR-025", "Playbook 可配置", "阶段角色、方法、质量检查以提示词/配置文件维护，不写死在业务代码。", "P1", "修改 playbook 不需改路由。"),
                ("FR-026", "独立评审", "评审与生成分离，评审只输出问题，不重写正文。", "P0", "评审结果包含严重级别、位置和建议。"),
            ],
        ),
        (
            "4.4  文档与图表",
            [
                ("FR-030", "文档块模型", "文档由标题、段落、列表、表格、图表、需求、测试用例、代码块组成。", "P0", "每个块有唯一 ID。"),
                ("FR-031", "Markdown 渲染", "把文档块渲染成可读 Markdown，图表渲染为 Mermaid/PlantUML 代码块。", "P0", "导出的 Markdown 包含完整章节和图表源码。"),
                ("FR-032", "图表支持", "支持 Mermaid 的流程图、时序图、类图、状态图、ER 图，以及 PlantUML 用例图。", "P0", "至少架构图、ER 图、时序图可生成。"),
                ("FR-033", "人工编辑", "用户可提交新的 blocks 数组，系统创建 author=human 的新版本。", "P0", "版本号递增，内容可回读。"),
                ("FR-034", "版本与恢复", "查看历史版本，恢复到指定版本；恢复也创建新版本。", "P0", "旧版本不被删除。"),
                ("FR-035", "人工修改保护", "重跑阶段时保留 origin=human 或 locked 的块。", "P0", "重跑后人工修改仍存在。"),
                ("FR-036", "模板与空白文档", "支持按课程模板新建文档，也支持从空白开始撰写。", "P1", "模板可替换，不影响业务代码。"),
                ("FR-037", "图表引用校验", "文档引用不存在的图表时，评审给出高优先级问题。", "P1", "评审问题包含图表 key。"),
            ],
        ),
        (
            "4.5  问答与需求补充",
            [
                ("FR-040", "阻塞/非阻塞问题", "Agent 可输出 blocking=true/false 的问题，阻塞问题阻止运行和批准。", "P0", "阶段详情展示未回答的阻塞问题。"),
                ("FR-041", "问题卡与默认值", "问题支持选项、默认答案和自由文本，降低回答成本。", "P0", "可使用默认值回答。"),
                ("FR-042", "回答后重跑", "回答阻塞问题后阶段变为 ready，用户重新运行以合并补充信息。", "P0", "未重跑前批准返回 STAGE_NOT_READY。"),
                ("FR-043", "设计阶段反向提需求", "设计/测试发现缺口时输出问题，用户回答后回写需求并升版本。", "P0", "至少有一个设计阶段提问的演示场景。"),
                ("FR-044", "问题历史", "保留已回答/未回答问题和回答时间，供过程审计。", "P1", "阶段详情可看到问答历史。"),
            ],
        ),
        (
            "4.6  评审",
            [
                ("FR-050", "确定性评审", "检查需求是否有用例、设计是否有落点、测试是否覆盖、图表引用是否存在。", "P0", "评审问题包含 severity、location、suggestion。"),
                ("FR-051", "高优先级阻断", "存在未解决 high 问题时，批准返回 409（UNRESOLVED_REVIEW_ISSUES）。", "P0", "问题解决后可批准。"),
                ("FR-052", "评审展示", "阶段详情展示评审问题，按严重级别排序。", "P0", "high 在前，包含定位和建议。"),
                ("FR-053", "LLM 语义评审", "在确定性规则之外，用模型检查语义一致性和遗漏。", "P2", "评审结果可人工确认。"),
            ],
        ),
        (
            "4.7  追溯与变更",
            [
                ("FR-060", "追溯边", "支持 derives_from、realizes、implements、verifies、depends_on 五类关系。", "P0", "追溯边可查询、可去重。"),
                ("FR-061", "追溯矩阵", "按需求汇总关联的设计元素和测试用例，标记是否覆盖。", "P0", "矩阵行包含 designs、tests、covered。"),
                ("FR-062", "变更请求", "输入变更描述、原因和可选影响节点，创建变更请求。", "P0", "返回 impact 和变更 ID。"),
                ("FR-063", "影响分析", "从变更描述提取节点 ID，沿追溯图 BFS 找影响范围。", "P0", "返回 seeds、nodes、stages、summary。"),
                ("FR-064", "应用变更", "把受影响阶段标记 stale，不自动重写产物。", "P0", "返回 staleStages。"),
                ("FR-065", "增量重跑", "用户选择受影响阶段重新运行，保留未受影响阶段。", "P1", "只更新相关阶段产物。"),
                ("FR-066", "变更历史", "记录变更描述、影响分析、应用时间和状态。", "P1", "项目详情可查看变更列表。"),
            ],
        ),
        (
            "4.8  导出",
            [
                ("FR-070", "JSON 导出", "导出项目、阶段、产物版本、图表和追溯边的结构化 JSON。", "P0", "JSON 可被前端或脚本消费。"),
                ("FR-071", "Markdown 导出", "合并各阶段产物为一份 Markdown，附追溯矩阵摘要。", "P0", "响应为 text/markdown。"),
                ("FR-072", "DOCX/PDF 导出", "按课程模板导出 Word/PDF，包含封面、目录、图表和页码。", "P1", "文档可提交，图表不丢失。"),
                ("FR-073", "图表与矩阵导出", "图表导出 SVG/PNG，追溯矩阵导出 XLSX。", "P1", "文件可单独打开。"),
            ],
        ),
        (
            "4.9  配置与运行",
            [
                ("FR-080", "健康检查", "返回服务状态、Agent 模式和当前时间。", "P0", "GET /api/health 返回 200。"),
                ("FR-081", "环境变量", "配置端口、数据库路径、CORS、模型地址、Key、温度和 token 上限。", "P0", "不修改代码即可切换环境。"),
                ("FR-082", "日志与错误码", "请求日志、运行日志、结构化错误码，避免把内部异常直接暴露给用户。", "P0", "错误响应包含 code、message、details。"),
                ("FR-083", "数据备份/重置", "支持备份 SQLite 文件、清空演示数据。", "P2", "可恢复或重建数据库。"),
                ("FR-084", "API 文档与示例", "提供 README、PowerShell 示例和错误码说明。", "P1", "新成员可按文档跑通。"),
            ],
        ),
        (
            "4.10  前端工作台",
            [
                ("FR-090", "阶段导航", "左侧展示五阶段状态、产物数量和待回答问题。", "P1", "点击阶段进入详情。"),
                ("FR-091", "文档/图表编辑", "中间区域编辑文档块和图表源码，右侧预览。", "P1", "编辑后保存新版本。"),
                ("FR-092", "问题卡与 Copilot", "展示 Agent 提问、回答输入、修改指令和运行记录。", "P1", "回答后阶段状态更新。"),
                ("FR-093", "Diff 与版本", "按块展示版本差异，支持恢复。", "P1", "可看到新增/删除/修改。"),
                ("FR-094", "追溯矩阵视图", "表格或图视图展示需求覆盖情况。", "P1", "未覆盖需求标红。"),
                ("FR-095", "导出与设置", "一键导出、切换模型、查看运行日志。", "P1", "导出文件可下载。"),
            ],
        ),
    ]

    for title, rows in groups:
        add_heading_cn(doc, title, 2)
        add_table(
            doc,
            ["编号", "需求名称", "需求描述", "优先级", "验收要点"],
            rows,
            widths=[1.45, 2.55, 7.35, 1.0, 3.0],
            font_size=8.3,
        )


def add_non_functional(doc: Document):
    add_heading_cn(doc, "5  非功能需求", 1)
    add_body(
        doc,
        "非功能需求用可验证的指标描述，避免“尽量快”“尽量安全”这类无法验收的表述。课程演示环境以单机、少量数据和 Mock 模式为基准。",
    )
    add_table(
        doc,
        ["编号", "类别", "要求", "验收指标"],
        [
            ("NFR-001", "性能", "健康检查、项目详情、阶段详情快速返回；Mock 模式阶段运行不长时间阻塞。", "健康检查 < 200ms；Mock 阶段 < 2s；真实 LLM 单阶段 < 120s 或超时提示。"),
            ("NFR-002", "可靠性", "阶段运行、产物/版本/追溯/问题写入要么全部成功，要么全部回滚。", "数据库事务覆盖一次运行的多表写入；失败运行可查询、可重试。"),
            ("NFR-003", "安全", "模型 Key 只在服务端；输入做长度和格式校验；不把异常堆栈返回给客户端。", "前端/响应/日志中不出现 Key；非法请求返回 4xx。"),
            ("NFR-004", "易用性", "错误信息包含错误码、可读说明和可操作的 details；阶段状态清楚。", "常见 409 错误能在 README 中查到；前端能根据 code 提示。"),
            ("NFR-005", "可维护性", "路由、编排、Agent、仓储、渲染分层；核心逻辑有类型和测试。", "TypeScript strict 通过；核心流程有自动化测试。"),
            ("NFR-006", "兼容性", "支持 Windows 本地演示和常见 Chromium 浏览器。", "Windows 11 + Node 24 可启动；Chrome/Edge 可访问。"),
            ("NFR-007", "可移植性", "数据与配置外置，不依赖特定云服务。", "换数据库/模型只需改配置和适配层。"),
            ("NFR-008", "数据一致性", "批准版本不可变；版本号递增；追溯边去重；删除项目级联清理。", "恢复历史版本不删除旧版本；重复追溯边不重复插入。"),
            ("NFR-009", "可观测性", "记录请求日志、运行模型、token 用量、错误和耗时。", "GET /api/runs/:id 可看到输入/输出/错误/token。"),
            ("NFR-010", "成本", "默认 Mock；真实模型限制 token、温度和重试次数。", "无 Key 不产生费用；单阶段重试不超过 2 次。"),
            ("NFR-011", "可扩展性", "新增阶段/Agent 不改路由和数据库主流程。", "阶段定义集中配置；新增阶段只需加定义和 Agent。"),
            ("NFR-012", "学术规范", "文档注明引用来源；不把模型生成内容伪装成人工结论。", "过程记录保留 Agent/人工来源；关键结论可追溯。"),
        ],
        widths=[1.6, 2.0, 7.4, 4.4],
        font_size=8.3,
    )


def add_data_requirements(doc: Document):
    add_heading_cn(doc, "6  数据需求", 1)

    add_heading_cn(doc, "6.1  数据实体", 2)
    add_table(
        doc,
        ["实体", "关键字段", "说明"],
        [
            ("Project", "id, name, one_liner, goals, constraints, glossary", "项目简报与全局术语。"),
            ("Stage", "id, project_id, key, status, order_index, approved_at", "五阶段及状态。"),
            ("Artifact", "id, project_id, stage_key, key, type, title, status, current_version_id", "文档/图表产物。"),
            ("ArtifactVersion", "id, artifact_id, version, blocks, diagrams, markdown, author, base_version_id", "不可变版本快照。"),
            ("Question", "id, code, project_id, stage_key, text, blocking, answer, status", "Agent 提问与人工回答。"),
            ("TraceLink", "id, project_id, stage_key, from_node, to_node, relation", "需求—设计—测试追溯边。"),
            ("Run", "id, project_id, stage_key, agent, status, input, output, tokens", "一次 Agent 运行的输入输出。"),
            ("ReviewIssue", "id, project_id, stage_key, run_id, severity, message, location, resolved", "评审问题。"),
            ("ChangeRequest", "id, project_id, description, impact, status", "变更请求与影响分析。"),
        ],
        widths=[3.2, 7.4, 4.8],
        font_size=8.5,
    )

    add_heading_cn(doc, "6.2  实体关系", 2)
    for text in [
        "一个 Project 包含 1..N 个 Stage，阶段顺序固定。",
        "一个 Project 包含 0..N 个 Artifact；一个 Artifact 属于一个阶段，包含 1..N 个 ArtifactVersion。",
        "一个 Project 包含 0..N 个 Question；问题按阶段归属，回答后保留历史。",
        "一个 Project 包含 0..N 个 TraceLink；追溯边连接需求、设计元素、接口、数据表和测试用例。",
        "一个 Stage 包含 0..N 个 Run；一个 Run 包含 0..N 个 ReviewIssue。",
        "一个 Project 包含 0..N 个 ChangeRequest；变更请求保存影响分析结果和应用状态。",
    ]:
        add_bullet(doc, text)

    add_heading_cn(doc, "6.3  数据约束", 2)
    add_table(
        doc,
        ["约束", "说明"],
        [
            ("唯一产物", "同一项目、阶段、产物 key 只能有一条 Artifact。"),
            ("唯一版本", "同一 Artifact 的 version 单调递增且唯一。"),
            ("唯一问题", "同一项目、阶段、问题文本只保留一条，避免重复提问。"),
            ("唯一追溯边", "同一 from/to/relation 只保留一条。"),
            ("批准不可变", "approved 版本作为基线，修改必须创建新版本。"),
            ("级联删除", "删除项目时级联删除阶段、产物、版本、问题、追溯、运行、评审、变更。"),
            ("外键开启", "SQLite 启动时开启 foreign_keys，保证引用完整性。"),
        ],
        widths=[3.0, 12.2],
        font_size=8.8,
    )

    add_heading_cn(doc, "6.4  数据字典（节选）", 2)
    add_table(
        doc,
        ["字段", "类型", "说明"],
        [
            ("projects.status", "enum", "not_started/ready/running/awaiting_answers/awaiting_approval/approved/stale/failed"),
            ("artifacts.status", "enum", "draft/approved"),
            ("artifact_versions.author", "enum", "agent/human"),
            ("artifact_versions.blocks_json", "JSON", "文档块数组，每个块有 id/type/origin/locked"),
            ("artifact_versions.diagrams_json", "JSON", "图表数组，包含 key/type/title/source"),
            ("questions.blocking", "boolean", "是否阻塞阶段运行/批准"),
            ("trace_links.relation", "enum", "derives_from/realizes/implements/verifies/depends_on"),
            ("runs.input_json", "JSON", "项目 + 上游产物 + 人工输入 + 阶段配置"),
            ("runs.output_json", "JSON", "归一化后的 StageOutput"),
            ("change_requests.impact_json", "JSON", "seeds/nodes/stages/summary"),
        ],
        widths=[4.4, 1.8, 9.0],
        font_size=8.5,
    )


def add_interface_requirements(doc: Document):
    add_heading_cn(doc, "7  接口需求", 1)

    add_heading_cn(doc, "7.1  用户界面", 2)
    add_table(
        doc,
        ["页面", "主要内容", "优先级"],
        [
            ("项目列表", "项目卡片、创建项目、进入工作台", "P1"),
            ("工作台", "阶段导航、文档/图表编辑、Copilot、运行记录", "P1"),
            ("阶段详情", "状态、产物、问题、评审、追溯、运行按钮", "P0（API）"),
            ("文档/图表编辑", "块编辑、图表源码、预览、版本、diff", "P1"),
            ("追溯矩阵", "需求覆盖表、未覆盖提示、关联节点", "P1"),
            ("变更中心", "变更描述、影响清单、stale 阶段、增量重跑", "P1"),
            ("设置", "模型模式、导出、日志、数据重置", "P2"),
        ],
        widths=[3.2, 9.8, 2.2],
        font_size=8.8,
    )

    add_heading_cn(doc, "7.2  REST API", 2)
    add_table(
        doc,
        ["方法", "路径", "用途", "优先级"],
        [
            ("GET", "/api/health", "健康检查与模型模式", "P0"),
            ("GET", "/api/stages", "阶段定义", "P0"),
            ("POST", "/api/projects", "创建项目", "P0"),
            ("GET", "/api/projects", "项目列表", "P0"),
            ("GET", "/api/projects/:id", "项目详情与进度", "P0"),
            ("PATCH", "/api/projects/:id", "修改项目简报", "P1"),
            ("DELETE", "/api/projects/:id", "删除项目", "P2"),
            ("GET", "/api/projects/:id/stages/:stage", "阶段详情", "P0"),
            ("POST", "/api/projects/:id/stages/:stage/run", "运行阶段", "P0"),
            ("POST", "/api/projects/:id/stages/:stage/approve", "批准阶段", "P0"),
            ("GET", "/api/projects/:id/artifacts", "项目产物列表", "P0"),
            ("GET", "/api/artifacts/:id", "产物详情与版本", "P0"),
            ("PATCH", "/api/artifacts/:id", "人工编辑", "P0"),
            ("POST", "/api/artifacts/:id/restore", "恢复版本", "P0"),
            ("POST", "/api/questions/:id/answer", "回答阶段问题", "P0"),
            ("GET", "/api/projects/:id/trace", "追溯图与矩阵", "P0"),
            ("POST", "/api/projects/:id/change-requests", "创建变更并分析", "P0"),
            ("POST", "/api/change-requests/:id/apply", "应用变更", "P0"),
            ("GET", "/api/projects/:id/export", "JSON 导出", "P0"),
            ("GET", "/api/projects/:id/export/markdown", "Markdown 导出", "P0"),
            ("GET", "/api/runs/:id", "运行记录", "P0"),
        ],
        widths=[1.4, 7.0, 5.6, 1.4],
        font_size=8.2,
    )

    add_heading_cn(doc, "7.3  LLM 接口", 2)
    for text in [
        "协议：OpenAI 兼容的 Chat Completions，支持自定义 baseURL、model、apiKey。",
        "请求：system prompt（阶段角色/规则）+ user prompt（项目、上游产物、人工输入、输出结构）。",
        "输出：JSON 对象；服务端做去围栏、补 ID、去重和 Zod 校验；不合法输出不落库。",
        "超时与重试：单次调用设置超时；解析/校验失败最多修复 1～2 次，避免无限重试。",
        "成本：默认 Mock；真实模式限制 max_tokens、temperature 和单阶段调用次数。",
    ]:
        add_bullet(doc, text)

    add_heading_cn(doc, "7.4  导出接口", 2)
    add_table(
        doc,
        ["格式", "内容", "状态"],
        [
            ("JSON", "项目、阶段、产物版本、图表、追溯边", "已实现"),
            ("Markdown", "合并各阶段产物 + 追溯矩阵摘要", "已实现"),
            ("DOCX/PDF", "封面、目录、正文、图表、页码", "P1，后续实现"),
            ("SVG/PNG/XLSX", "图表文件、追溯矩阵", "P1，后续实现"),
        ],
        widths=[3.0, 9.0, 3.2],
        font_size=8.8,
    )

    add_heading_cn(doc, "7.5  错误模型", 2)
    add_body(
        doc,
        "所有业务错误返回统一 JSON：{\"error\":{\"code\":\"...\",\"message\":\"...\",\"details\":...}}。HTTP 状态码用于区分大类，code 用于前端精确提示。",
    )
    add_table(
        doc,
        ["HTTP", "错误码", "场景"],
        [
            ("400", "VALIDATION_ERROR", "请求体/路径参数不合法"),
            ("404", "NOT_FOUND", "项目、阶段、产物、问题、运行不存在"),
            ("409", "UPSTREAM_NOT_APPROVED", "上游未批准"),
            ("409", "BLOCKING_QUESTIONS", "存在未回答的阻塞问题"),
            ("409", "STAGE_NOT_READY", "阶段没有可批准的最新版本"),
            ("409", "UNRESOLVED_REVIEW_ISSUES", "存在高优先级评审问题"),
            ("409", "NO_ARTIFACTS", "阶段没有可批准产物"),
            ("503", "LLM_NOT_CONFIGURED", "真实模式缺少 API Key"),
        ],
        widths=[1.4, 5.2, 8.6],
        font_size=8.6,
    )


def add_use_cases(doc: Document):
    add_heading_cn(doc, "8  用例分析", 1)

    add_heading_cn(doc, "8.1  参与者", 2)
    add_table(
        doc,
        ["参与者", "说明"],
        [
            ("项目成员", "主要使用者；创建项目、运行阶段、回答问题、编辑文档、发起变更。"),
            ("课程教师/评审", "查看项目进度、文档、图表、追溯矩阵和过程记录。"),
            ("LLM 服务", "外部系统参与者；提供文本生成能力。"),
            ("定时任务/脚本（可选）", "批量运行、导出或回归测试。"),
        ],
        widths=[3.4, 11.8],
        font_size=8.8,
    )

    add_heading_cn(doc, "8.2  用例清单", 2)
    add_table(
        doc,
        ["编号", "用例", "参与者", "目标", "优先级"],
        [
            ("UC-01", "创建项目", "项目成员", "建立一个包含五阶段的项目", "P0"),
            ("UC-02", "查看阶段详情", "项目成员/教师", "了解阶段状态、产物、问题和评审", "P0"),
            ("UC-03", "运行阶段", "项目成员", "生成阶段文档和图表", "P0"),
            ("UC-04", "回答阻塞问题", "项目成员", "补充信息，使阶段可继续", "P0"),
            ("UC-05", "编辑产物", "项目成员", "修改文档块或图表源码并保存版本", "P0"),
            ("UC-06", "批准阶段", "项目成员", "确认产物，进入下一阶段", "P0"),
            ("UC-07", "变更影响分析", "项目成员", "分析变更影响并标记 stale", "P0"),
            ("UC-08", "查看追溯矩阵", "项目成员/教师", "检查需求覆盖情况", "P1"),
            ("UC-09", "导出文档包", "项目成员", "导出 JSON/Markdown/DOCX/PDF", "P0/P1"),
            ("UC-10", "切换模型模式", "项目成员/管理员", "在 Mock 与真实 LLM 间切换", "P1"),
        ],
        widths=[1.6, 3.2, 3.4, 5.4, 1.6],
        font_size=8.5,
    )

    add_heading_cn(doc, "8.3  核心用例描述", 2)

    use_cases = [
        (
            "UC-03  运行阶段",
            [
                ("用例编号", "UC-03"),
                ("参与者", "项目成员"),
                ("前置条件", "项目存在；上游阶段已批准；没有未回答的阻塞问题。"),
                ("触发条件", "用户点击“运行阶段”或调用 run API。"),
                ("主成功场景", "1. 系统校验上游和阻塞问题；2. 拼装项目、上游产物、问答/指令；3. 创建运行记录；4. 调用阶段 Agent；5. 归一化并校验输出；6. 保存产物、版本、问题、追溯边、评审；7. 阶段进入 awaiting_answers 或 awaiting_approval。"),
                ("异常场景", "上游未批准 → 409 UPSTREAM_NOT_APPROVED；有阻塞问题 → 409 BLOCKING_QUESTIONS；Agent 失败/输出不合法 → 运行 failed，阶段 failed。"),
                ("后置条件", "运行记录可查询；产物和问题已保存；阶段状态与结果一致。"),
                ("关联需求", "FR-010～FR-016、FR-020～FR-024、FR-030～FR-032、FR-040、FR-050"),
            ],
        ),
        (
            "UC-04  回答阻塞问题",
            [
                ("用例编号", "UC-04"),
                ("参与者", "项目成员"),
                ("前置条件", "阶段存在 status=open 且 blocking=true 的问题。"),
                ("触发条件", "用户填写答案或选择默认值。"),
                ("主成功场景", "1. 系统校验答案非空；2. 保存答案和回答时间；3. 如果没有其他阻塞问题，阶段从 awaiting_answers 变为 ready；4. 用户重新运行阶段。"),
                ("异常场景", "答案为空 → 409 ANSWER_REQUIRED；问题不存在 → 404；未重跑直接批准 → 409 STAGE_NOT_READY。"),
                ("后置条件", "问题 status=answered；阶段可运行；回答进入下一次运行输入。"),
                ("关联需求", "FR-040～FR-044、BR-002、BR-005"),
            ],
        ),
        (
            "UC-05  编辑产物",
            [
                ("用例编号", "UC-05"),
                ("参与者", "项目成员"),
                ("前置条件", "阶段已有产物和当前版本。"),
                ("触发条件", "用户修改文档块/图表并保存。"),
                ("主成功场景", "1. 读取当前 blocks；2. 修改选中块；3. 提交完整 blocks 和 diagrams；4. 系统渲染 Markdown；5. 创建 author=human 的新版本；6. 产物状态变为 draft。"),
                ("异常场景", "产物不存在 → 404；blocks 为空/类型不合法 → 400；图表引用不存在 → 评审提示。"),
                ("后置条件", "旧版本保留；新版本可查看/恢复；后续重跑保留人工块。"),
                ("关联需求", "FR-030～FR-035、BR-003、BR-005"),
            ],
        ),
        (
            "UC-06  批准阶段",
            [
                ("用例编号", "UC-06"),
                ("参与者", "项目成员"),
                ("前置条件", "阶段为 awaiting_approval；无阻塞问题；无未解决 high 评审问题。"),
                ("触发条件", "用户点击“批准”。"),
                ("主成功场景", "1. 系统校验上游、状态、问题和评审；2. 阶段置 approved；3. 产物置 approved；4. 下游已有产物的阶段标记 stale；5. 返回阶段详情。"),
                ("异常场景", "状态不对 → 409 STAGE_NOT_READY；有阻塞问题 → 409 BLOCKING_QUESTIONS；有 high 问题 → 409 UNRESOLVED_REVIEW_ISSUES。"),
                ("后置条件", "阶段成为只读基线；下游可运行；变更时受追溯保护。"),
                ("关联需求", "FR-013～FR-015、FR-050～FR-052、BR-001、BR-003、BR-004"),
            ],
        ),
        (
            "UC-07  变更影响分析",
            [
                ("用例编号", "UC-07"),
                ("参与者", "项目成员"),
                ("前置条件", "项目已有需求/设计/测试追溯边。"),
                ("触发条件", "用户提交变更描述，例如“增加站内聊天”。"),
                ("主成功场景", "1. 从描述提取节点 ID；2. 沿追溯图 BFS 找关联节点；3. 按节点类型映射到阶段；4. 生成影响摘要；5. 用户确认后应用变更；6. 受影响阶段标记 stale。"),
                ("异常场景", "没有追溯边 → 影响为空，提示先完成需求/设计；变更不存在 → 404。"),
                ("后置条件", "变更记录保存；阶段 stale；用户可选择增量重跑。"),
                ("关联需求", "FR-060～FR-066、BR-006、BR-007"),
            ],
        ),
    ]

    for title, rows in use_cases:
        paragraph = doc.add_paragraph()
        paragraph.paragraph_format.space_before = Pt(8)
        paragraph.paragraph_format.space_after = Pt(2)
        paragraph.paragraph_format.keep_with_next = True
        run = paragraph.add_run(title)
        set_run_font(run, HEAD_FONT, 10.5, bold=True, color=DARK)
        add_table(
            doc,
            ["项目", "内容"],
            rows,
            widths=[2.8, 12.4],
            font_size=8.5,
            first_col_bold=True,
            keep_together=True,
        )


def add_trace_and_acceptance(doc: Document):
    add_heading_cn(doc, "9  需求追踪与验收", 1)

    add_heading_cn(doc, "9.1  需求优先级", 2)
    add_table(
        doc,
        ["优先级", "定义", "处理策略"],
        [
            ("P0", "MVP 必须完成，缺失会导致流程不闭环", "本轮必须实现并测试"),
            ("P1", "课程演示增强，明显提升体验", "MVP 后优先实现"),
            ("P2", "后续迭代/生产化能力", "记录需求，暂不排期"),
        ],
        widths=[2.0, 8.0, 5.2],
        font_size=9,
    )

    add_heading_cn(doc, "9.2  验收标准", 2)
    add_table(
        doc,
        ["编号", "验收项", "通过标准"],
        [
            ("AC-01", "项目创建", "创建后自动生成 5 个阶段，顺序和标题正确。"),
            ("AC-02", "流程门禁", "上游未批准运行下游返回 409 UPSTREAM_NOT_APPROVED。"),
            ("AC-03", "阶段运行", "运行成功后产生至少 1 份文档和 1 张图，阶段进入 awaiting_approval。"),
            ("AC-04", "问题门禁", "设计阶段 blocking 问题未回答时不能批准；回答后必须重跑才能批准。"),
            ("AC-05", "人工编辑", "PATCH 产物后版本递增，旧版本保留，可恢复。"),
            ("AC-06", "人工修改保护", "重跑阶段后，人工修改的块仍存在。"),
            ("AC-07", "追溯矩阵", "每个 P0 需求至少有设计落点和测试用例，矩阵 covered=true。"),
            ("AC-08", "变更分析", "变更请求返回影响阶段；apply 后相关阶段变为 stale。"),
            ("AC-09", "导出", "JSON/Markdown 导出包含项目、产物、图表和追溯信息。"),
            ("AC-10", "Mock 模式", "没有 API Key 时，五个阶段仍可跑通核心流程。"),
            ("AC-11", "错误处理", "非法请求返回统一错误结构，不泄露堆栈和密钥。"),
            ("AC-12", "自动化测试", "核心 API 测试全部通过，typecheck/build 通过。"),
        ],
        widths=[1.8, 4.2, 9.2],
        font_size=8.6,
    )

    add_heading_cn(doc, "9.3  需求追踪矩阵（节选）", 2)
    add_table(
        doc,
        ["需求", "模块/接口", "验证方式", "状态"],
        [
            ("FR-001", "ProjectRepo.create / POST /api/projects", "API 测试：创建后 5 个阶段", "已实现"),
            ("FR-011", "Orchestrator.runStage / run API", "API 测试：运行后产物和状态", "已实现"),
            ("FR-012", "runStage 上游校验", "API 测试：409 UPSTREAM_NOT_APPROVED", "已实现"),
            ("FR-013", "approveStage / approve API", "API 测试：阶段 approved", "已实现"),
            ("FR-030", "BlockSchema / ArtifactRepo", "单元/接口：blocks 存取", "已实现"),
            ("FR-033", "PATCH /api/artifacts/:id", "API 测试：版本递增", "已实现"),
            ("FR-035", "mergeHumanBlocks", "API 测试：重跑保留人工块", "已实现"),
            ("FR-040", "QuestionRepo / answer API", "API 测试：blocking 问题", "已实现"),
            ("FR-050", "reviewStageOutput", "API 测试：评审通过/阻断", "已实现"),
            ("FR-061", "getTraceGraph / trace API", "API 测试：矩阵 covered=true", "已实现"),
            ("FR-063", "ImpactAnalyzer", "API 测试：变更影响阶段", "已实现"),
            ("FR-071", "exportMarkdown", "API 测试：Markdown 包含 FR-001", "已实现"),
        ],
        widths=[2.0, 5.8, 5.4, 2.0],
        font_size=8.4,
    )


def add_risks(doc: Document):
    add_heading_cn(doc, "10  风险与应对", 1)
    add_table(
        doc,
        ["风险", "影响", "概率", "应对"],
        [
            ("模型编造需求/设计", "文档看似完整但经不起追问", "中", "先澄清后生成；sourceRefs；确定性评审；人工门禁"),
            ("上下文过长导致遗忘", "前后矛盾", "中", "产物卡 + ID 清单 + 章节检索；关键约束首尾各放一次"),
            ("图表语法错误", "演示翻车", "中", "解析校验 + 自动修复 2 次 + 源码兜底"),
            ("变更后全量重跑", "覆盖人工修改", "中", "块级版本；人工块保护；stale 只提示不自动改"),
            ("范围过大做不完", "演示不完整", "高", "MVP 只做五阶段 + 变更；编码/部署 P2"),
            ("只会跑脚本化输入", "被质疑演示工程", "中", "准备 3 个不同项目；现场换简单项目"),
            ("API Key/费用失控", "安全/账单", "低", "服务端调用；限额；Mock 默认；重试上限"),
            ("数据丢失", "课程材料丢失", "低", "SQLite 备份；导出 JSON/Markdown；版本历史"),
        ],
        widths=[4.0, 4.8, 1.4, 5.0],
        font_size=8.5,
    )


def add_conclusion(doc: Document):
    add_heading_cn(doc, "11  结论与后续迭代", 1)
    add_body(
        doc,
        "本需求分析把“软件工程流程 + 智能体协作 + 文档图表 + 追溯变更”拆成可验证的需求。当前后端 MVP 已实现项目、阶段、产物、版本、问题、评审、追溯、变更和导出等核心能力；Mock 模式可以在没有外部模型的情况下跑通全流程。",
    )
    add_body(
        doc,
        "后续迭代按优先级推进：先接真实 LLM 并调优三个核心 playbook，再做 SSE/流式与前端工作台，最后补 DOCX/PDF/XLSX 导出和更完善的评审。编码 Agent、部署执行和多人协作放在 P2。",
    )
    add_table(
        doc,
        ["阶段", "交付物", "状态"],
        [
            ("需求分析", "本 SRS、用例、验收标准", "本版本"),
            ("后端 MVP", "Fastify + SQLite + 五阶段 + Mock/LLM + 测试", "已完成"),
            ("前端工作台", "阶段导航、编辑器、图表预览、问题卡、diff", "待开发"),
            ("真实 LLM", "DeepSeek/Qwen 接入 + playbook 调优", "待开发"),
            ("导出增强", "DOCX/PDF/XLSX + 图表文件", "待开发"),
            ("编码/部署", "代码骨架、单测、部署执行", "P2"),
        ],
        widths=[3.0, 9.4, 2.8],
        font_size=8.8,
    )


def add_appendix(doc: Document):
    add_heading_cn(doc, "附录 A  需求优先级说明", 1)
    add_body(
        doc,
        "P0 需求构成本轮课程演示的最小闭环：创建项目、运行五阶段、回答阻塞问题、编辑产物、批准阶段、查看追溯、发起变更、导出 JSON/Markdown。P1 需求用于提升演示效果和可用性；P2 需求用于后续课程设计或生产化。",
    )
    add_body(
        doc,
        "需求编号按模块分段：FR-0xx 项目管理，FR-01x 阶段流程，FR-02x 智能体，FR-03x 文档图表，FR-04x 问答，FR-05x 评审，FR-06x 追溯变更，FR-07x 导出，FR-08x 配置运行，FR-09x 前端。",
    )

    add_heading_cn(doc, "附录 B  参考资料", 1)
    for text in [
        "郑建华老师转发的《从 OpenAI 和 Anthropic 的研究看软件工程走向》。",
        "本项目《软件工程全流程智能体工作台——实施方案 v0.1》。",
        "本项目后端 README 与 API 示例。",
        "OpenAI / Anthropic 关于 agentic engineering、harness 与长任务智能体的公开资料。",
    ]:
        add_bullet(doc, text)

    add_body(
        doc,
        "说明：本需求分析中的“已实现”指当前后端 MVP 的代码与自动化测试范围；“待开发”指已纳入需求但尚未实现的前端、导出增强和编码/部署能力。",
        indent=False,
    )


def main():
    doc = build_document()
    add_cover(doc)
    add_revision_and_toc(doc)
    add_introduction(doc)
    add_overview(doc)
    add_process(doc)
    add_functional_requirements(doc)
    add_non_functional(doc)
    add_data_requirements(doc)
    add_interface_requirements(doc)
    add_use_cases(doc)
    add_trace_and_acceptance(doc)
    add_risks(doc)
    add_conclusion(doc)
    add_appendix(doc)

    doc.core_properties.title = "软件工程全流程智能体工作台 需求分析说明书"
    doc.core_properties.subject = "软件工程课程项目需求规格说明书（SRS）"
    doc.core_properties.author = "计算机 241 项目组"
    doc.core_properties.keywords = "软件工程, 智能体, 需求分析, SRS, 多智能体"
    doc.core_properties.comments = "V1.0 需求基线；后端 MVP 已实现，前端与导出能力迭代中。"

    doc.save(OUTPUT)
    print(OUTPUT)


if __name__ == "__main__":
    main()
