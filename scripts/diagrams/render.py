#!/usr/bin/env python3
"""Render AXIOM diagrams (HTML/CSS) to PNG via Playwright, per charts skill."""
import asyncio
import os
from playwright.async_api import async_playwright

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(BASE, "out")
os.makedirs(OUT, exist_ok=True)

JOBS = [
    ("architecture.html", "axiom_architecture.png"),
    ("er.html", "axiom_er_schema.png"),
    ("demand-lifecycle.html", "axiom_demand_lifecycle.png"),
    ("scheduling-pipeline.html", "axiom_scheduling_pipeline.png"),
]


async def render(page, html_name, png_name):
    await page.goto(f"file://{os.path.join(BASE, html_name)}", wait_until="networkidle")
    await page.wait_for_timeout(400)
    el = page.locator("#root")
    bbox = await el.bounding_box()
    if bbox:
        fit_w = max(1200, int(bbox["width"] + 80))
        fit_h = int(bbox["height"] + 80)
        await page.set_viewport_size({"width": fit_w, "height": fit_h})
        await page.wait_for_timeout(200)
    path = os.path.join(OUT, png_name)
    await el.screenshot(path=path)
    size_kb = os.path.getsize(path) / 1024
    print(f"OK {png_name}: {size_kb:.0f} KB, bbox={bbox['width']:.0f}x{bbox['height']:.0f}")


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        page = await browser.new_page(
            viewport={"width": 1400, "height": 900}, device_scale_factor=2
        )
        for html_name, png_name in JOBS:
            await render(page, html_name, png_name)
        await browser.close()


if __name__ == "__main__":
    asyncio.run(main())
