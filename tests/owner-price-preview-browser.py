"""Offline Chromium UI checks. Run from the StoreNest repository root."""
from pathlib import Path
from urllib.parse import urlsplit
import os
from playwright.sync_api import sync_playwright, expect

ROOT = Path.cwd()
URL = "https://owner-fixture.invalid/"


def route(request):
    u = urlsplit(request.request.url)
    path = (ROOT / u.path.lstrip("/")).resolve()
    if u.hostname == "owner-fixture.invalid" and path.is_relative_to(ROOT) and path.is_file():
        return request.fulfill(path=path)
    # No auth, remote assets, database writes, payment calls or live traffic.
    return request.abort()


def run(page, width, height, theme):
    page.set_viewport_size({"width": width, "height": height})
    page.goto(URL + "business-owner.html")
    page.evaluate("""theme => {
        document.documentElement.dataset.theme = theme;
        currentUser = {id:"fixture-owner"};
        businessItems = []; businessCategories = [];
        showView("account");
    }""", theme)

    def open_item(category, item=None):
        page.evaluate("""([category, item]) => {
            closeModal(document.getElementById("itemModal"));
            currentBusiness = {id:"fixture-store", name:"Fixture store", category};
            openItemModal(item);
        }""", [category, item])
        assert page.locator("#itemModal").is_visible(), "Existing item modal did not open"
        # The original desktop modal focuses the name field on a short timer.
        if width > 768:
            page.wait_for_timeout(100)
            expect(page.locator("#itemName")).to_be_focused()

    def outputs(field, adjustment, total):
        panel = page.locator(field + " .owner-price-preview")
        assert panel.is_visible(), field
        expect(panel.locator("output")).to_have_text([adjustment, total])
        assert panel.locator("input,textarea,[contenteditable=true]").count() == 0

    def layout():
        # All preview rows must fit their container in both themes and all viewports.
        assert page.locator("#itemModal .owner-price-preview:visible").evaluate_all("""panels => panels.every(el => {
            const rect=el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= window.innerWidth+1 &&
                   el.scrollWidth <= el.clientWidth+1;
        })""")
        modal_overflow = page.locator("#itemModal .item-modal").evaluate("""el => {
            const r=el.getBoundingClientRect();
            if(el.scrollWidth <= el.clientWidth+1)return null;
            return {width:el.clientWidth,scroll:el.scrollWidth,overflow:[...el.querySelectorAll("*")].filter(n=>{
                const b=n.getBoundingClientRect();return b.width>0&&(b.right>r.right+1||n.scrollWidth>n.clientWidth+3);
            }).slice(0,30).map(n=>({tag:n.tagName,id:n.id,cls:n.className,left:n.getBoundingClientRect().left,right:n.getBoundingClientRect().right,scroll:n.scrollWidth,width:n.clientWidth,text:n.textContent.slice(0,80)}))};
        }""")
        assert modal_overflow is None, modal_overflow

    open_item("food-drink")
    field = page.locator("#itemPrice")
    field.fill("25")
    outputs("#itemPriceField", "+ R 1.25", "R 26.25")
    assert field.input_value() == "25"
    layout()
    field.fill("0.10")
    outputs("#itemPriceField", "+ R 0.01", "R 0.11")
    field.fill("-1")
    outputs("#itemPriceField", "—", "—")
    field.fill("")
    outputs("#itemPriceField", "—", "—")

    open_item("beauty", {"id":"fixed-service", "item_type":"service", "name":"Haircut", "price":105, "normal_price":100})
    outputs("#itemPriceField", "+ R 5.00", "R 105.00")
    assert field.input_value() == "100"
    layout()
    open_item("local-services", {"id":"range-service", "item_type":"service", "name":"Repair",
                               "price_range_min":210, "price_range_max":525, "price":210, "normal_price":200, "normal_price_range_min":200, "normal_price_range_max":500})
    outputs("#bookingPricingFields .field:nth-child(1)", "+ R 10.00", "R 210.00")
    outputs("#bookingPricingFields .field:nth-child(2)", "+ R 25.00", "R 525.00")
    assert page.locator("#bookingPricingFields .owner-price-preview").count() == 2
    assert not page.locator("#itemPriceField").is_visible()
    range_max = page.locator("#itemPriceRangeMax")
    range_max.fill("300")
    outputs("#bookingPricingFields .field:nth-child(2)", "+ R 15.00", "R 315.00")
    range_max.press("ControlOrMeta+a")
    range_max.press("Backspace")
    expect(range_max).to_have_value("")
    outputs("#bookingPricingFields .field:nth-child(2)", "—", "—")
    layout()

    open_item("local-services")
    outputs("#bookingPricingFields .field:nth-child(1)", "—", "—")
    outputs("#bookingPricingFields .field:nth-child(2)", "—", "—")

    open_item("fashion", {"id":"variant-item", "item_type":"product", "name":"Shirt", "price":100,
        "fashion_color_sets":[{"id":"blue", "name":"Blue", "price":120,
            "sharedBasePrice":100, "useSharedSizes":False, "sizes":[{"id":"small","name":"S","price":130}]}]})
    outputs(".fashion-shared-base-price", "+ R 5.00", "R 105.00")
    outputs(".owner-price-preview-field", "+ R 6.00", "R 126.00")
    outputs(".owner-price-preview-chip", "+ R 6.50", "R 136.50")
    page.locator("[data-fashion-size-price]").fill("150")
    outputs(".owner-price-preview-chip", "+ R 7.50", "R 157.50")
    layout()
    open_item("food-drink", {"id":"edit", "item_type":"product", "name":"Kota", "normal_price":25, "price":26.25})
    assert field.input_value() == "25"
    outputs("#itemPriceField", "+ R 1.25", "R 26.25")
    page.evaluate("""() => {
        window.savedRows=[];
        loadAuth=async()=>({from:()=>({update(row){savedRows.push(row); return this},eq(){return this},select:async()=>({data:[{id:'edit'}]})})});
        loadBusinessData=async()=>{};
    }""")
    page.locator('#itemForm button[type=submit]').click()
    page.wait_for_function("savedRows.length === 1")
    saved = page.evaluate("savedRows[0]")
    assert saved["normal_price"] == 25 and "price" not in saved
    print(f"PASS: {width} x {height}, {theme} mode")


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM"))
    for width, height in [(1440, 900), (390, 844), (320, 640)]:
        for theme in ["light", "dark"]:
            page = browser.new_page(service_workers="block")
            page.set_default_timeout(5000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/*", route)
            run(page, width, height, theme)
            assert not errors, errors
            page.close()
    browser.close()
