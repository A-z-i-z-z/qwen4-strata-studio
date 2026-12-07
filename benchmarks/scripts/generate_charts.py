#!/usr/bin/env python3
"""
Generate publication-grade benchmark charts and system architecture diagram
from measured JSON benchmark data in benchmarks/data/.

Visual style: Warm Editorial Paper Plate (Dieter Rams / Linear inspired) —
high contrast and crisp on both GitHub Light and GitHub Dark modes.
"""

from __future__ import annotations

import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch, Patch
import numpy as np


ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT / "benchmarks" / "data"
OUT_DIR = ROOT / "docs" / "assets"
OUT_DIR.mkdir(parents=True, exist_ok=True)

# Warm Editorial Palette (zero neon, zero muddy darks)
BG = "#FAF8F4"
PANEL = "#FFFFFF"
PANEL_ALT = "#F3EFE7"
BORDER = "#DDD5C8"
GRID = "#E7E1D6"
INK = "#1B1917"
INK_SUB = "#57524A"
INK_MUTE = "#857E74"

ACCENT = "#C8552E"       # Terracotta (hero / default)
ACCENT_LIGHT = "#E08463"
ACCENT_SOFT = "#F6E2DA"
SLATE = "#2D5B7C"        # Deep slate blue (secondary series)
SLATE_LIGHT = "#6B93B0"
SLATE_SOFT = "#DFEAEF"
SAGE = "#2A7B5F"         # Muted emerald-sage (pass / speedup)
SAGE_SOFT = "#DCF0E8"
AMBER = "#B87A14"        # Warm amber (memory / KV)
AMBER_SOFT = "#F5EBD6"
NEUTRAL = "#8C8478"      # Baseline neutral
NEUTRAL_LIGHT = "#B4ACA2"
NEUTRAL_SOFT = "#EAE5DC"

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["Segoe UI", "DejaVu Sans", "Arial", "Helvetica"],
    "axes.edgecolor": BORDER,
    "axes.linewidth": 0.9,
    "xtick.color": INK_SUB,
    "ytick.color": INK_SUB,
    "text.color": INK,
    "figure.facecolor": BG,
    "axes.facecolor": PANEL,
    "savefig.facecolor": BG,
    "savefig.edgecolor": BG,
})


def load_json(name: str):
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


def add_header(fig, kicker: str, title: str, subtitle: str):
    fig.text(0.035, 0.955, kicker.upper(), fontsize=8.5, fontweight="bold",
             color=ACCENT, family="sans-serif")
    fig.text(0.035, 0.912, title, fontsize=16.5, fontweight="bold", color=INK)
    fig.text(0.035, 0.875, subtitle, fontsize=9.6, color=INK_SUB)
    fig.text(
        0.965, 0.942, "MEASURED · RTX 4060 8 GB",
        fontsize=8.2, fontweight="bold", color=SAGE, ha="right", va="center",
        bbox=dict(boxstyle="round,pad=0.38", facecolor=SAGE_SOFT, edgecolor=SAGE, linewidth=0.9),
    )


def add_footer(fig, text: str):
    fig.text(0.035, 0.018, text, fontsize=8.2, color=INK_MUTE)
    fig.text(0.965, 0.018, "qwen4-strata-studio", fontsize=8.2,
             color=INK_MUTE, ha="right", family="monospace")


def style_axes(ax, grid_axis="y"):
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.spines["left"].set_color(BORDER)
    ax.spines["bottom"].set_color(BORDER)
    ax.grid(axis=grid_axis, color=GRID, linestyle="--", linewidth=0.8, zorder=0)
    ax.set_axisbelow(True)


# =============================================================================
# 1. ARCHITECTURE & MEMORY FLOW DIAGRAM
# =============================================================================
def build_architecture_diagram():
    fig, ax = plt.subplots(figsize=(14.8, 8.4), dpi=220)
    ax.set_xlim(0, 100)
    ax.set_ylim(0, 100)
    ax.axis("off")

    add_header(
        fig,
        "System Architecture & Memory Hierarchy",
        "How Qwen4-35B-A3B (262K Context + Q8_0 Engram + Vision) Fits on 8 GB VRAM",
        "Measured footprint on RTX 4060 8 GB + Ryzen 5 5600X + 32 GB DDR4 + NVMe SSD · Strata PR #8211 (CUDA 13.3 sm_89)",
    )

    def draw_card(x, y, w, h, title, subtitle, items, header_color, fill_color, border_color):
        box = FancyBboxPatch(
            (x, y), w, h,
            boxstyle="round,pad=0.35,rounding_size=1.3",
            facecolor=PANEL, edgecolor=border_color, linewidth=1.3, zorder=2
        )
        ax.add_patch(box)
        hdr_h = 8.2
        hdr = FancyBboxPatch(
            (x, y + h - hdr_h), w, hdr_h,
            boxstyle="round,pad=0.35,rounding_size=1.3",
            facecolor=fill_color, edgecolor=border_color, linewidth=1.1, zorder=3
        )
        ax.add_patch(hdr)
        ax.text(x + 1.3, y + h - 2.9, title, fontsize=10.3, fontweight="bold",
                color=header_color, va="center", zorder=4)
        ax.text(x + 1.3, y + h - 6.0, subtitle, fontsize=7.8, color=INK_SUB, va="center", zorder=4)

        top_cursor = y + h - hdr_h - 2.2
        n_items = len(items)
        avail_h = (h - hdr_h - 3.4)
        gap = 1.7
        item_h = (avail_h - gap * (n_items - 1)) / n_items

        for idx, (it_title, it_badge, it_desc, badge_col, badge_bg) in enumerate(items):
            iy = top_cursor - (idx + 1) * item_h - idx * gap
            ib = FancyBboxPatch(
                (x + 1.0, iy), w - 2.0, item_h,
                boxstyle="round,pad=0.22,rounding_size=0.85",
                facecolor=PANEL_ALT, edgecolor=BORDER, linewidth=0.9, zorder=3
            )
            ax.add_patch(ib)
            ax.text(x + 1.8, iy + item_h - 2.7, it_title, fontsize=8.8, fontweight="bold",
                    color=INK, va="center", zorder=4)
            if it_badge:
                ax.text(
                    x + w - 1.7, iy + item_h - 2.7, it_badge,
                    fontsize=7.4, fontweight="bold", color=badge_col,
                    ha="right", va="center", zorder=5,
                    bbox=dict(boxstyle="round,pad=0.2", facecolor=badge_bg, edgecolor=badge_col, linewidth=0.7),
                )
            ax.text(x + 1.8, iy + item_h - 6.4, it_desc, fontsize=7.6,
                    color=INK_SUB, va="top", linespacing=1.35, zorder=4)

    col_y = 17.5
    col_h = 64.0
    col_w = 21.1
    xs = [1.6, 26.8, 52.0, 77.2]

    draw_card(
        xs[0], col_y, col_w, col_h,
        "1 · NVMe SSD Storage",
        "37.5 GB total on-disk footprint",
        [
            ("Q8_0 Engram (PLE)", "20.27 GB",
             "Direct SSD streaming (--ple-io direct)\n~34,655 rows/s · 0 RAM bloat",
             AMBER, AMBER_SOFT),
            ("GSQ-RCO IQ3_XXS", "15.77 GB",
             "trunk40.gguf (14.02 GB) + pack-trunk40\n(1.75 GB) · ISTA-DASLab quant",
             SLATE, SLATE_SOFT),
            ("Dec 7 MTP-Q4 Head", "0.49 GB",
             "Official Dec 7 blk.40 MTP weights\nquantized to IQ4_NL (--mtp-q4 all)",
             ACCENT, ACCENT_SOFT),
            ("Vision mmproj BF16", "0.84 GB",
             "mmproj-Qwen4-35B-A3B-BF16.gguf\nLoaded on CPU tower (0 VRAM)",
             SAGE, SAGE_SOFT),
        ],
        INK, PANEL_ALT, BORDER,
    )

    draw_card(
        xs[1], col_y, col_w, col_h,
        "2 · System RAM & CPU",
        "32 GB DDR4 · Ryzen 5 5600X (6C/12T)",
        [
            ("100% Expert Pool", "11.28 GiB",
             "All MoE experts stay resident in RAM\nZero disk paging during decode!",
             SLATE, SLATE_SOFT),
            ("262K Offloaded KV", "1.99 GiB",
             "k8v4 quantized KV (INT8 K + Q4 V)\nStreams seamlessly beyond 20K window",
             AMBER, AMBER_SOFT),
            ("CPU Vision Tower", "0 VRAM",
             "strata-vision.exe (6 AVX2 threads)\n1.26 s / image · preserves GPU budget",
             SAGE, SAGE_SOFT),
            ("Total Host Footprint", "24.4 GiB",
             "Measured 23.6–25.0 GiB across\n32K / 65K / 131K / 262K tiers",
             INK, NEUTRAL_SOFT),
        ],
        SLATE, SLATE_SOFT, SLATE,
    )

    draw_card(
        xs[2], col_y, col_w, col_h,
        "3 · RTX 4060 (8 GB)",
        "CUDA 13.3 sm_89 · q4_lite geometry",
        [
            ("Hot Expert Cache", "1,827–2,051",
             "VRAM expert slots guided by learned\nrouter profile (--expert-cache auto)",
             ACCENT, ACCENT_SOFT),
            ("Resident KV Cache", "20K tokens",
             "--kv-resident 20480 in VRAM (k8v4)\nZero PCIe wait for active context",
             AMBER, AMBER_SOFT),
            ("MTP Speculative Gen", "--spec 3",
             "Dec 7 MTP-Q4 draft head on GPU\n75–84% accept · +35–44% speedup",
             SAGE, SAGE_SOFT),
            ("Measured VRAM", "7.20 GiB",
             "7,157–7,371 MiB / 8,192 MiB total\n512 MiB headroom (--vram-reserve)",
             ACCENT, ACCENT_SOFT),
        ],
        ACCENT, ACCENT_SOFT, ACCENT,
    )

    draw_card(
        xs[3], col_y, col_w, col_h,
        "4 · Agentic Workbench",
        "127.0.0.1 loopback · zero external deps",
        [
            ("Strata Server", ":8095",
             "OpenAI /v1 + Anthropic /v1/messages\nOfficial Off / Low / High / XHigh",
             SLATE, SLATE_SOFT),
            ("Pi Agent RPC", "15 Tools",
             "web_search · web_fetch · run_python\nrender_artifact · git_inspect · 6 Skills",
             SAGE, SAGE_SOFT),
            ("Qwen4 Smart Guard", "Active",
             "12K output trimmer + loop breaker\nReal Pi RPC Auto-Compact & Retry",
             AMBER, AMBER_SOFT),
            ("Studio WebUI v3.0", ":8787",
             "Sandboxed HTML/SVG/Mermaid drawer\nUnified diffs · Plan bar · Live tok/s",
             ACCENT, ACCENT_SOFT),
        ],
        SAGE, SAGE_SOFT, SAGE,
    )

    # Clean spacious 2-line arrow labels centered in the 4.1-unit gaps
    arrow_specs = [
        (xs[0] + col_w + 0.55, xs[1] - 0.55, 51.0, "PLE +\nWeights"),
        (xs[1] + col_w + 0.55, xs[2] - 0.55, 51.0, "PCIe\nHot Slots"),
        (xs[2] + col_w + 0.55, xs[3] - 0.55, 51.0, "Tokens\n/ SSE"),
    ]
    for x1, x2, y_arr, lbl in arrow_specs:
        arr = FancyArrowPatch(
            (x1, y_arr), (x2, y_arr),
            arrowstyle="-|>,head_length=5.5,head_width=3.6",
            color=INK_SUB, linewidth=1.6, zorder=6
        )
        ax.add_patch(arr)
        ax.text((x1 + x2) / 2, y_arr + 2.4, lbl, fontsize=6.9, fontweight="bold",
                color=INK_SUB, ha="center", va="bottom", linespacing=1.15, zorder=7)

    # Bottom Measured KPI Strip
    kpi_y = 4.8
    kpi_h = 9.5
    kpi_box = FancyBboxPatch(
        (1.6, kpi_y), 96.7, kpi_h,
        boxstyle="round,pad=0.35,rounding_size=1.2",
        facecolor=PANEL, edgecolor=BORDER, linewidth=1.2, zorder=2
    )
    ax.add_patch(kpi_box)

    kpis = [
        ("95.8 – 102.9 tok/s", "262K Code Decode (111.6 peak)", ACCENT),
        ("1,871 tok/s", "19K Long-Context Prefill", SLATE),
        ("262,144 tokens", "Max Context · All Needle PASS", SAGE),
        ("7.0 – 7.2 GiB", "7,157–7,371 MiB on 8 GB RTX 4060", AMBER),
        ("1.26 s / image", "CPU Vision (0 VRAM overhead)", INK),
    ]
    seg_w = 96.7 / len(kpis)
    for i, (val, desc, col) in enumerate(kpis):
        cx = 1.6 + seg_w * (i + 0.5)
        ax.text(cx, kpi_y + 6.2, val, fontsize=11.8, fontweight="bold", color=col, ha="center", va="center", zorder=4)
        ax.text(cx, kpi_y + 2.6, desc, fontsize=8.0, color=INK_SUB, ha="center", va="center", zorder=4)
        if i > 0:
            lx = 1.6 + seg_w * i
            ax.plot([lx, lx], [kpi_y + 1.5, kpi_y + kpi_h - 1.5], color=BORDER, linewidth=0.9, zorder=3)

    add_footer(fig, "All numbers measured directly on Windows 11 · RTX 4060 8 GB · Ryzen 5 5600X · 32 GB RAM · Strata PR #8211 (commit 6ce175a49).")
    plt.subplots_adjust(left=0.01, right=0.99, top=0.86, bottom=0.03)
    out = OUT_DIR / "01-architecture-diagram.png"
    fig.savefig(out, dpi=220)
    plt.close(fig)
    print("Saved:", out)


# =============================================================================
# 2. DEC 7 MTP SPECULATIVE DECODING SPEEDUP CHART
# =============================================================================
def build_mtp_chart():
    data = load_json("mtp_scaling.json")
    labels_map = {
        "nomtp-256k-k8v4-q4": "No MTP (Lookup Only · Q4 Engram)",
        "mtp1207-q4all-s2-q4": "Dec 7 MTP-Q4 · spec 2 · Q4 Engram",
        "mtp1207-q4all-s3-kvgrow": "Dec 7 MTP-Q4 · spec 3 · kv-grow",
        "mtp1207-q4all-s4-q4": "Dec 7 MTP-Q4 · spec 4 · Q4 Engram",
        "mtp1207-full-s3-q4": "Dec 7 Full MTP · spec 3 · Q4 Engram",
        "mtp1207-q4all-s3-q8": "DEFAULT: MTP-Q4 · spec 3 · Q8_0 Engram",
        "mtp1207-q4all-s3-q4": "Dec 7 MTP-Q4 · spec 3 · Q4 Engram",
    }
    order = [
        "nomtp-256k-k8v4-q4",
        "mtp1207-q4all-s2-q4",
        "mtp1207-q4all-s3-kvgrow",
        "mtp1207-q4all-s4-q4",
        "mtp1207-full-s3-q4",
        "mtp1207-q4all-s3-q8",
        "mtp1207-q4all-s3-q4",
    ]
    by_id = {d["id"]: d for d in data}
    rows = [by_id[k] for k in order]

    fig, (ax1, ax2) = plt.subplots(
        1, 2, figsize=(13.4, 6.8), dpi=220,
        gridspec_kw={"width_ratios": [1.58, 1.0], "wspace": 0.12}
    )

    add_header(
        fig,
        "Speculative Decoding Impact",
        "Dec 7, 2026 Qwen4 MTP Weights Deliver +35% to +44% Decode Speedup",
        "GSQ-RCO IQ3_XXS · 262K Context · k8v4 KV (--kv-resident 20480) · Vision ON · Idle SSD",
    )

    y = np.arange(len(rows))
    h = 0.34
    c1 = [r["code1_tps"] for r in rows]
    c2 = [r["code2_tps"] for r in rows]
    base_avg = (rows[0]["code1_tps"] + rows[0]["code2_tps"]) / 2.0

    def_idx = order.index("mtp1207-q4all-s3-q8")
    ax1.axhspan(def_idx - 0.45, def_idx + 0.45, color=ACCENT_SOFT, alpha=0.55, zorder=0)
    ax2.axhspan(def_idx - 0.45, def_idx + 0.45, color=ACCENT_SOFT, alpha=0.55, zorder=0)

    colors1 = [NEUTRAL if i == 0 else (ACCENT if i == def_idx else SLATE) for i in range(len(rows))]
    colors2 = [NEUTRAL_LIGHT if i == 0 else (ACCENT_LIGHT if i == def_idx else SLATE_LIGHT) for i in range(len(rows))]

    bars1 = ax1.barh(y + h / 2, c1, height=h, color=colors1, edgecolor="none", zorder=3)
    bars2 = ax1.barh(y - h / 2, c2, height=h, color=colors2, edgecolor="none", zorder=3)

    ax1.axvline(base_avg, color=NEUTRAL, linestyle=":", linewidth=1.25, zorder=2)
    ax1.text(
        base_avg, 6.62, f"No-MTP baseline avg: {base_avg:.1f} tok/s",
        fontsize=7.8, fontweight="bold", color=INK_SUB, ha="center", va="center",
        bbox=dict(boxstyle="round,pad=0.22", facecolor=PANEL, edgecolor=BORDER, linewidth=0.8),
        zorder=5
    )

    for i, (b1, b2, r) in enumerate(zip(bars1, bars2, rows)):
        avg = (r["code1_tps"] + r["code2_tps"]) / 2.0
        delta = (avg - base_avg) / base_avg * 100.0
        ax1.text(b1.get_width() + 1.0, b1.get_y() + b1.get_height() / 2,
                 f"{r['code1_tps']:.1f}", va="center", fontsize=8.1,
                 fontweight="bold" if i == def_idx else "normal", color=INK)
        ax1.text(b2.get_width() + 1.0, b2.get_y() + b2.get_height() / 2,
                 f"{r['code2_tps']:.1f}", va="center", fontsize=8.1, color=INK_SUB)
        if i > 0:
            mx = max(r["code1_tps"], r["code2_tps"])
            ax1.text(mx + 8.6, y[i], f"+{delta:.0f}%", va="center", fontsize=8.2,
                     fontweight="bold", color=SAGE,
                     bbox=dict(boxstyle="round,pad=0.18", facecolor=SAGE_SOFT, edgecolor="none"))

    ax1.set_yticks(y)
    ax1.set_yticklabels([labels_map[r["id"]] for r in rows], fontsize=8.7)
    for tick_i, lbl in enumerate(ax1.get_yticklabels()):
        if tick_i == def_idx:
            lbl.set_fontweight("bold")
            lbl.set_color(ACCENT)
    ax1.set_xlim(0, 115)
    ax1.set_ylim(-0.6, 7.0)
    ax1.set_xlabel("Decode Throughput (tokens / sec)", fontsize=9.2, fontweight="bold", color=INK)
    ax1.set_title("A · Decode Speed (Python & TypeScript Coding)", fontsize=10.5, fontweight="bold",
                  color=INK, loc="left", pad=10)
    style_axes(ax1, grid_axis="x")

    # Explicit accurate legend handles
    legend_handles = [
        Patch(facecolor=SLATE, label="Python LRU Code Prompt"),
        Patch(facecolor=SLATE_LIGHT, label="TypeScript Code Prompt"),
        Patch(facecolor=ACCENT, label="Production Default (Q8_0)"),
    ]
    ax1.legend(handles=legend_handles, loc="lower right", frameon=True,
               facecolor=PANEL, edgecolor=BORDER, fontsize=7.9)

    # Right panel: Draft Acceptance Rate (%)
    acc_rates = []
    acc_labels = []
    for r in rows:
        a1, n1 = map(int, r["draft1"].split("/"))
        a2, n2 = map(int, r["draft2"].split("/"))
        pct = (a1 + a2) / (n1 + n2) * 100.0
        acc_rates.append(pct)
        acc_labels.append(f"{pct:.0f}%  ({a1 + a2}/{n1 + n2})")

    bar_cols = [NEUTRAL if i == 0 else (ACCENT if i == def_idx else SAGE) for i in range(len(rows))]
    ax2.barh(y, acc_rates, height=0.52, color=bar_cols, alpha=0.90, zorder=3)
    for i, (pct, txt) in enumerate(zip(acc_rates, acc_labels)):
        ax2.text(pct + 1.5, y[i], txt, va="center", fontsize=8.3,
                 fontweight="bold" if i == def_idx else "normal", color=INK)

    ax2.set_yticks(y)
    ax2.set_yticklabels([])
    ax2.set_xlim(0, 122)
    ax2.set_ylim(-0.6, 7.0)
    ax2.set_xlabel("Draft Token Acceptance Rate (%)", fontsize=9.2, fontweight="bold", color=INK)
    ax2.set_title("B · MTP Draft Acceptance (Combined Prompts)", fontsize=10.5, fontweight="bold",
                  color=INK, loc="left", pad=10)
    style_axes(ax2, grid_axis="x")

    add_footer(fig, "Source: benchmarks/data/mtp_scaling.json · Peak live Studio v3.0 session speed reached 111.6 tok/s on Default Q8_0 Engram.")
    plt.subplots_adjust(left=0.265, right=0.975, top=0.80, bottom=0.11)
    out = OUT_DIR / "02-mtp-speedup-chart.png"
    fig.savefig(out, dpi=220)
    plt.close(fig)
    print("Saved:", out)


# =============================================================================
# 3. CONTEXT WINDOW SCALING (32K -> 65K -> 131K -> 262K)
# =============================================================================
def build_context_tiers_chart():
    data = load_json("ctx_tiers.json")
    labels = [
        "32K\n100% VRAM",
        "65K\n100% VRAM",
        "65K\n20K Res",
        "131K\n20K Res",
        "262K\n(Default)",
    ]
    x = np.arange(len(data))
    c1 = [d["code1_tps"] for d in data]
    c2 = [d["code2_tps"] for d in data]
    pf = [d["p4k_tps"] for d in data]
    slots = [d["slots"] for d in data]
    vram_gib = [d["vram_mib"] / 1024.0 for d in data]
    ram_gib = [d["ram_gib"] for d in data]

    fig, axes = plt.subplots(1, 3, figsize=(14.2, 6.5), dpi=220, gridspec_kw={"wspace": 0.24})
    add_header(
        fig,
        "Context Window Scaling on 8 GB VRAM",
        "Flat ~96–103 tok/s Decode From 32K All The Way To 262K Context",
        "GSQ-RCO IQ3_XXS · Q8_0 Engram · k8v4 KV · Dec 7 MTP-Q4 (spec 3) · CPU Vision ON · All Needle Tests PASS",
    )

    # Panel A: Decode speed
    ax = axes[0]
    w = 0.36
    ax.bar(x - w / 2, c1, width=w, color=ACCENT, label="Code Prompt 1", zorder=3)
    ax.bar(x + w / 2, c2, width=w, color=SLATE, label="Code Prompt 2", zorder=3)
    for i in range(len(data)):
        ax.text(x[i] - w / 2, c1[i] + 1.5, f"{c1[i]:.1f}", ha="center", va="bottom", fontsize=7.6, fontweight="bold", color=INK)
        ax.text(x[i] + w / 2, c2[i] + 1.5, f"{c2[i]:.1f}", ha="center", va="bottom", fontsize=7.6, color=INK_SUB)
    ax.set_ylim(0, 122)
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=8.0)
    ax.get_xticklabels()[4].set_fontweight("bold")
    ax.get_xticklabels()[4].set_color(ACCENT)
    ax.set_ylabel("Tokens / sec", fontsize=9.0, fontweight="bold")
    ax.set_title("A · Decode Throughput", fontsize=10.5, fontweight="bold", loc="left", pad=10)
    style_axes(ax, grid_axis="y")
    ax.legend(loc="lower right", frameon=True, facecolor=PANEL, edgecolor=BORDER, fontsize=8.0)

    # Panel B: 4K Prefill
    ax = axes[1]
    cols_pf = [SLATE, SLATE, SAGE, SLATE, ACCENT]
    bars = ax.bar(x, pf, width=0.56, color=cols_pf, zorder=3)
    for i, b in enumerate(bars):
        ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 32,
                f"{pf[i]:,.0f}", ha="center", va="bottom", fontsize=8.3, fontweight="bold", color=INK)
    # Clean non-overlapping callout placed directly above bar 4 with vertical arrow
    ax.annotate(
        "19K long-context prefill:\n1,871 tok/s (Needle PASS)",
        xy=(4.0, pf[4] + 145), xytext=(3.15, 2240),
        ha="center", va="center",
        fontsize=7.9, fontweight="bold", color=SAGE,
        bbox=dict(boxstyle="round,pad=0.35", facecolor=SAGE_SOFT, edgecolor=SAGE, linewidth=0.9),
        arrowprops=dict(arrowstyle="->", color=SAGE, lw=1.25, connectionstyle="arc3,rad=-0.18"),
        zorder=6,
    )
    ax.set_ylim(0, 2480)
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=8.0)
    ax.get_xticklabels()[4].set_fontweight("bold")
    ax.get_xticklabels()[4].set_color(ACCENT)
    ax.set_ylabel("Prompt Tokens / sec", fontsize=9.0, fontweight="bold")
    ax.set_title("B · 4K Prompt Prefill Speed", fontsize=10.5, fontweight="bold", loc="left", pad=10)
    style_axes(ax, grid_axis="y")

    # Panel C: GPU Expert Slots + Memory Budget (wider bars so inside labels never clip)
    ax = axes[2]
    bar_cols = [AMBER if i != 4 else ACCENT for i in range(len(data))]
    bars = ax.bar(x, slots, width=0.68, color=bar_cols, alpha=0.92, zorder=3)
    for i, b in enumerate(bars):
        ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 35,
                f"{slots[i]:,}", ha="center", va="bottom", fontsize=8.4, fontweight="bold", color=INK)
        ax.text(b.get_x() + b.get_width() / 2, 180,
                f"{vram_gib[i]:.2f}G\nVRAM\n\n{ram_gib[i]:.1f}G\nRAM",
                ha="center", va="bottom", fontsize=7.0, color="#FFFFFF", fontweight="bold", linespacing=1.18)
    ax.set_ylim(0, 2420)
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=8.0)
    ax.get_xticklabels()[4].set_fontweight("bold")
    ax.get_xticklabels()[4].set_color(ACCENT)
    ax.set_ylabel("VRAM-Resident Expert Slots", fontsize=9.0, fontweight="bold")
    ax.set_title("C · GPU Expert Budget & Footprint", fontsize=10.5, fontweight="bold", loc="left", pad=10)
    style_axes(ax, grid_axis="y")

    add_footer(fig, "Source: benchmarks/data/ctx_tiers.json · 65K (20K Res) frees +384 GPU expert slots vs 65K (100% VRAM), boosting peak decode to 105.4 tok/s.")
    plt.subplots_adjust(left=0.055, right=0.98, top=0.79, bottom=0.145)
    out = OUT_DIR / "03-context-tiers-chart.png"
    fig.savefig(out, dpi=220)
    plt.close(fig)
    print("Saved:", out)


# =============================================================================
# 4. QUANTIZATION FIT (IQ3_XXS vs UD-Q4_K_M) & KV CACHE PRECISION MATRIX
# =============================================================================
def build_quant_and_kv_chart():
    ctx_data = load_json("ctx_tiers.json")
    ud_data = load_json("ud_q4km_comparison.json")
    kv_data = load_json("kv_engram_matrix.json")

    gsq_262 = [d for d in ctx_data if d["id"] == "262k-res-q8"][0]
    gsq_avg = (gsq_262["code1_tps"] + gsq_262["code2_tps"]) / 2.0

    ud_128 = [d for d in ud_data if d["id"] == "ud-q4km-128k-q4"][0]
    ud_256 = [d for d in ud_data if d["id"] == "ud-q4km-256k-q8"][0]

    fig, (ax1, ax2) = plt.subplots(
        1, 2, figsize=(13.6, 6.2), dpi=220,
        gridspec_kw={"width_ratios": [1.22, 1.0], "wspace": 0.28}
    )

    add_header(
        fig,
        "Quantization Fit & KV Cache Precision",
        "Why GSQ-RCO IQ3_XXS Is ~8–10x Faster Than UD-Q4_K_M on 32 GB RAM",
        "All experts fit in RAM (11.28 GiB vs 18.77 GiB SSD spill) · Plus 262K KV cache precision comparison (q4_0 / k8v4 / int8)",
    )

    # Left Panel: GSQ-RCO IQ3_XXS vs Unsloth UD-Q4_K_M
    q_labels = [
        "GSQ-RCO IQ3_XXS\n262K · Q8 Engram\n(11.3G in RAM)",
        "Unsloth UD-Q4_K_M\n128K · Q4 · 13G Cap\n(18.8G + SSD spill)",
        "Unsloth UD-Q4_K_M\n256K · Q8 · 13G Cap\n(18.8G + SSD spill)",
        "Unsloth UD-Q4_K_M\n256K · Q8 · Auto\n(5.6G RAM + SSD)",
    ]
    q_vals = [gsq_avg, ud_128["code1_tps"], ud_256["code1_tps"], 5.8]
    q_prefills = [gsq_262["p4k_tps"], ud_128["p4k_pf_tps"], ud_256["p4k_pf_tps"], 220.4]
    q_slots = [gsq_262["slots"], ud_128["slots"], ud_256["slots"], 664]
    y = np.arange(len(q_labels))[::-1]
    q_cols = [ACCENT, SLATE, SLATE_LIGHT, NEUTRAL]

    bars = ax1.barh(y, q_vals, height=0.56, color=q_cols, zorder=3)
    for idx, (b, val, pf, sl) in enumerate(zip(bars, q_vals, q_prefills, q_slots)):
        if idx == 0:
            ax1.text(val - 3.0, b.get_y() + b.get_height() / 2,
                     f"{val:.1f} tok/s  (100% RAM · {sl:,} GPU slots)",
                     va="center", ha="right", fontsize=8.4, fontweight="bold", color="#FFFFFF")
        else:
            ratio = gsq_avg / val
            ax1.text(val + 1.5, b.get_y() + b.get_height() / 2,
                     f"{val:.1f} tok/s  ({ratio:.1f}x slower · {pf:,.0f} prefill)",
                     va="center", ha="left", fontsize=8.1, color=INK)

    ax1.set_yticks(y)
    ax1.set_yticklabels(q_labels, fontsize=8.3)
    ax1.get_yticklabels()[0].set_fontweight("bold")
    ax1.get_yticklabels()[0].set_color(ACCENT)
    ax1.set_xlim(0, 114)
    ax1.set_xlabel("Decode Throughput (tokens / sec)", fontsize=9.2, fontweight="bold")
    ax1.set_title("A · 32 GB RAM Wall: Full-RAM Fit vs SSD Expert Spill", fontsize=10.5,
                  fontweight="bold", loc="left", pad=10)
    style_axes(ax1, grid_axis="x")

    # Right Panel: KV Cache Precision at 262K Context (q4_0 vs k8v4 vs int8)
    kv_ids = ["256k-q4_0-mtpq4s4-q4", "256k-k8v4-mtpq4s4-q8", "256k-int8-mtpq4s4-q4"]
    kv_by_id = {d["id"]: d for d in kv_data}
    kv_rows = [kv_by_id[k] for k in kv_ids]
    kv_names = ["q4_0\n(K=Q4, V=Q4)", "k8v4 (Default)\n(K=INT8, V=Q4)", "int8\n(K=INT8, V=INT8)"]
    kv_ram = [r["kv_ram_gib"] for r in kv_rows]
    kv_pf = [r["p4k_prefill_tps"] for r in kv_rows]
    kv_slots = [r["vram_expert_slots"] for r in kv_rows]

    kx = np.arange(len(kv_rows))
    kv_cols = [SLATE, ACCENT, AMBER]
    bars_kv = ax2.bar(kx, kv_ram, width=0.54, color=kv_cols, zorder=3)
    for i, (b, rm, pf, sl) in enumerate(zip(bars_kv, kv_ram, kv_pf, kv_slots)):
        ax2.text(b.get_x() + b.get_width() / 2, rm + 0.08,
                 f"{rm:.2f} GiB", ha="center", va="bottom", fontsize=9.2,
                 fontweight="bold", color=ACCENT if i == 1 else INK)
        ax2.text(b.get_x() + b.get_width() / 2, rm / 2,
                 f"4K Prefill:\n{pf:,.0f} tok/s\n\nGPU Slots:\n{sl:,}",
                 ha="center", va="center", fontsize=7.6, color="#FFFFFF", fontweight="bold", linespacing=1.2)

    ax2.annotate(
        "Sweet spot: protects sensitive\nAttention Keys at INT8 while\nsaving 23% KV RAM vs INT8",
        xy=(1.0, kv_ram[1] + 0.28), xytext=(0.65, 3.05),
        fontsize=7.9, fontweight="bold", color=ACCENT, ha="center", va="center",
        bbox=dict(boxstyle="round,pad=0.34", facecolor=ACCENT_SOFT, edgecolor=ACCENT, linewidth=0.9),
        arrowprops=dict(arrowstyle="->", color=ACCENT, lw=1.2, connectionstyle="arc3,rad=0.12"),
    )

    ax2.set_ylim(0, 3.55)
    ax2.set_xticks(kx)
    ax2.set_xticklabels(kv_names, fontsize=8.5)
    ax2.get_xticklabels()[1].set_fontweight("bold")
    ax2.get_xticklabels()[1].set_color(ACCENT)
    ax2.set_ylabel("262K Context KV Cache RAM (GiB)", fontsize=9.2, fontweight="bold")
    ax2.set_title("B · 262K KV Precision Trade-Off (All Needle PASS)", fontsize=10.5,
                  fontweight="bold", loc="left", pad=10)
    style_axes(ax2, grid_axis="y")

    add_footer(fig, "Sources: benchmarks/data/ctx_tiers.json, ud_q4km_comparison.json, kv_engram_matrix.json · Vision PASS verified on both quants (1.26 s IQ3_XXS vs 6.54 s UD-Q4_K_M).")
    plt.subplots_adjust(left=0.175, right=0.975, top=0.79, bottom=0.145)
    out = OUT_DIR / "04-quant-and-kv-comparison.png"
    fig.savefig(out, dpi=220)
    plt.close(fig)
    print("Saved:", out)


if __name__ == "__main__":
    build_architecture_diagram()
    build_mtp_chart()
    build_context_tiers_chart()
    build_quant_and_kv_chart()
    print("All 4 publication-grade graphics generated cleanly.")
