"""Exercise the debug shell on an empty CI emulator. Never target a handset."""
import re
import subprocess
import time
import xml.etree.ElementTree as ET

PKG = "za.storenest.bankbridge.debug"
COMPONENT = PKG + "/za.storenest.bankbridge.BridgeListener"


def adb(*args):
    return subprocess.check_output(["adb", "-e", *args], text=True, timeout=45)


def find(label, partial=False, predicate=None):
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        adb("shell", "uiautomator", "dump", "/data/local/tmp/bridge-ui.xml")
        root = ET.fromstring(adb("shell", "cat", "/data/local/tmp/bridge-ui.xml"))
        for node in root.iter("node"):
            text = node.get("text", "")
            if node.get("package") == PKG and (label in text if partial else text.casefold() == label.casefold()):
                if predicate is None or predicate(text):
                    return node
        time.sleep(0.4)
    raise AssertionError("Missing app UI element: " + label)


def tap(label):
    bounds = find(label).attrib["bounds"]
    x1, y1, x2, y2 = map(int, re.findall(r"\d+", bounds))
    adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


def main():
    assert adb("shell", "getprop", "ro.kernel.qemu").strip() == "1"
    adb("install", "-r", "app/build/outputs/apk/debug/app-debug.apk")
    adb("install", "-r", "app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk")
    suite = adb("shell", "am", "instrument", "-w", "-e", "class",
                "za.storenest.bankbridge.FixtureQueueTest", PKG + ".test/androidx.test.runner.AndroidJUnitRunner")
    assert "OK (1 test)" in suite, suite
    print("PASS: 40 and 100 concurrent synthetic observations plus replays, revisions and quarantine in Room")
    manifest = adb("shell", "dumpsys", "package", PKG)
    for permission in ("INTERNET", "READ_SMS", "RECEIVE_SMS", "SEND_SMS", "BIND_ACCESSIBILITY_SERVICE"):
        assert "android.permission." + permission not in manifest, permission
    adb("shell", "wm", "size", "1080x3000")
    adb("shell", "wm", "density", "240")
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
    adb("shell", "wm", "dismiss-keyguard")
    adb("shell", "am", "start", "-W", "-n", PKG + "/za.storenest.bankbridge.BridgeActivity")
    tap("Continue to status")
    find("Notification access · Off", partial=True)
    find("Cloud transmission · Disabled", partial=True,
         predicate=lambda text: re.search(r"Local device identity · [0-9a-f]{64}", text))
    adb("shell", "cmd", "notification", "allow_listener", COMPONENT)
    try:
        find("Listener · Connected", partial=True)
    finally:
        adb("shell", "cmd", "notification", "disallow_listener", COMPONENT)
    find("Listener · Access off", partial=True)
    tap("Developer testing")
    tap("Generate R30.00")
    find("Stored ·", partial=True)
    tap("Replay the last synthetic ID")
    find("Duplicate ignored", partial=True)
    tap("Connection status")
    find("Local synthetic queue readable · 1 entries", partial=True)
    tap("Run local queue health check")
    find("Local worker · SUCCEEDED", partial=True)
    adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS")
    adb("shell", "cmd", "notification", "allow_listener", COMPONENT)
    try:
        find("Listener · Connected", partial=True)
        # Shell uses a copied fixture title, with a different posting package and signer.
        adb("shell", "cmd", "notification", "post", "-t", "'StoreNest synthetic fixture v1'",
            "foreign", "'CREDIT|ZAR|30.01|SN0123456789ABCD'")
        for expected in (2, 3):
            tap("Developer testing")
            tap("Post synthetic parser fixture")
            find("Posted synthetic R30.01 fixture", partial=True)
            tap("Connection status")
            find(f"Local synthetic queue readable · {expected} entries", partial=True)
    finally:
        adb("shell", "cmd", "notification", "disallow_listener", COMPONENT)
    print("PASS: Android callbacks from own signed debug APK, foreign post ignored, identical content and reused slot")
    print("PASS: optional access, grant, binding, revocation, Keystore identity, synthetic insert/replay and local worker")


if __name__ == "__main__":
    main()
