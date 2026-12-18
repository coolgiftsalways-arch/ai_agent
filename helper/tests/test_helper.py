from __future__ import annotations

import io
import json

import pytest

from nexa_helper.actions import Actions
from nexa_helper.errors import HelperError
from nexa_helper.ocr import Ocr
from nexa_helper.protocol import handle_line, serve
from nexa_helper.safety import AppAllowlist, StopSwitch, check_text, escape_send_keys, parse_keys, point_in_window
from nexa_helper.screen import find_element, find_window, list_windows, read_window
from nexa_helper.server import build_handlers
from nexa_helper.voice import Voice

from fakes import FakeBackend, FakeDriver, FakeNode, notepad


def chrome(name: str) -> FakeNode:
    return FakeNode(name, app="chrome")


def setup(apps=("notepad",), **window_options):
    log: list = []
    window = notepad(log, **window_options)
    backend = FakeBackend([window, chrome("Gmail - Google Chrome"), chrome("मराठी - Google Chrome"),
                           FakeNode("Program Manager", app="explorer"), FakeNode("Taskbar", app="explorer"),
                           FakeNode("", app="x")])
    stop = StopSwitch()
    actions = Actions(backend, FakeDriver(log), AppAllowlist(apps), stop)
    return actions, backend, window, log, stop


# ---------------------------------------------------------------- protocol

def test_protocol_rejects_unknown_methods_and_bad_requests():
    handlers = {"ping": lambda p: {"ok": True}}
    assert handle_line('{"id": 1, "method": "ping"}', handlers) == {"id": 1, "result": {"ok": True}}
    assert handle_line('{"id": 2, "method": "rm_rf"}', handlers)["error"]["code"] == "unknown_method"
    assert handle_line('{"id": 3, "method": "__class__"}', handlers)["error"]["code"] == "unknown_method"
    assert handle_line("not json", handlers)["error"]["code"] == "bad_request"
    assert handle_line("[1, 2]", handlers)["error"]["code"] == "bad_request"
    assert handle_line('{"id": 4, "method": "ping", "params": [1]}', handlers)["error"]["code"] == "bad_request"
    assert handle_line("   ", handlers) is None


def test_protocol_hides_unexpected_error_details():
    def boom(params):
        raise RuntimeError(r"C:\Users\secret\path exploded")

    def known(params):
        raise HelperError("Shown to user", "not_found", {"candidates": []})

    reply = handle_line('{"id": 1, "method": "boom"}', {"boom": boom})
    assert "secret" not in json.dumps(reply)
    assert reply["error"]["code"] == "failed"
    assert handle_line('{"id": 2, "method": "known"}', {"known": known})["error"] == {
        "message": "Shown to user", "code": "not_found", "data": {"candidates": []},
    }


def test_serve_announces_ready_then_answers_each_line():
    stdout = io.StringIO()
    serve({"ping": lambda p: {"ok": True}}, io.StringIO('{"id":1,"method":"ping"}\n\n{"id":2,"method":"ping"}\n'),
          stdout, {"version": 1})
    lines = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert lines[0] == {"ready": True, "version": 1}
    assert [line["id"] for line in lines[1:]] == [1, 2]


def test_protocol_keeps_non_ascii_text():
    stdout = io.StringIO()
    serve({"t": lambda p: {"title": "मराठी"}}, io.StringIO('{"id":1,"method":"t"}\n'), stdout, {})
    assert "मराठी" in stdout.getvalue()


# ---------------------------------------------------------------- reading

def test_list_windows_skips_untitled_and_program_manager():
    _, backend, *_ = setup()
    titles = [w["title"] for w in list_windows(backend)["windows"]]
    assert titles == ["Notes.txt - Notepad", "Gmail - Google Chrome", "मराठी - Google Chrome"]


def test_find_window_prefers_exact_then_unique_partial():
    _, backend, *_ = setup()
    assert find_window(backend, "notes.txt - notepad").name == "Notes.txt - Notepad"
    assert find_window(backend, "notepad").name == "Notes.txt - Notepad"
    with pytest.raises(HelperError) as ambiguous:
        find_window(backend, "chrome")
    assert ambiguous.value.code == "ambiguous"
    assert len(ambiguous.value.data["candidates"]) == 2
    with pytest.raises(HelperError) as missing:
        find_window(backend, "photoshop")
    assert missing.value.code == "not_found"


def test_read_window_reads_elements_but_never_password_text():
    _, backend, *_ = setup()
    result = read_window(backend, "Notepad", 50)
    elements = result["elements"]
    names = [e["name"] for e in elements]
    assert "File" in names and "Save" in names
    editor = next(e for e in elements if e["name"] == "Text editor")
    assert editor["value"] == "hello world"
    assert editor["rect"] == [100, 100, 400, 300]
    password = next(e for e in elements if e["name"] == "Password")
    assert "value" not in password
    assert not any(e["type"] == "Pane" and not e["name"] for e in elements)  # unnamed containers skipped
    assert result["truncated"] is False


def test_read_window_truncates_and_reports_missing_or_ambiguous():
    _, backend, *_ = setup()
    small = read_window(backend, "Notepad", 2)
    assert len(small["elements"]) == 2 and small["truncated"] is True
    assert read_window(backend, "chrome", 10)["error"] == "ambiguous"
    assert read_window(backend, "photoshop", 10) == {"error": "none", "candidates": []}


def test_read_window_survives_elements_that_disappear():
    window = FakeNode("App", children=[FakeNode("gone", "Button", broken=True), FakeNode("OK", "Button")])
    result = read_window(FakeBackend([window]), "App", 10)
    assert [e["name"] for e in result["elements"]] == ["OK"]


def test_find_element_exact_beats_partial_and_asks_when_unclear():
    window = notepad()
    assert find_element(window, "save").name == "Save"            # exact wins over "Save as"
    assert find_element(window, "file", "MenuItem").name == "File"
    with pytest.raises(HelperError):
        find_element(window, "file", "Button")
    with pytest.raises(HelperError) as unclear:
        find_element(FakeNode("W", children=[FakeNode("Open file"), FakeNode("Open folder")]), "open")
    assert unclear.value.code == "ambiguous"
    assert find_element(FakeNode("W", children=[FakeNode("Open file"), FakeNode("Open folder")]), "open", index=2).name == "Open folder"


# ---------------------------------------------------------------- safety rules

def test_allowlist_is_off_until_apps_are_listed():
    with pytest.raises(HelperError) as off:
        AppAllowlist([]).check(notepad())
    assert "screen.allowedApps" in off.value.message
    AppAllowlist(["Notepad.exe"]).check(notepad())
    with pytest.raises(HelperError):
        AppAllowlist(["notepad"]).check(chrome("Gmail"))


@pytest.mark.parametrize("keys,expected", [
    ("ctrl+s", ["ctrl", "s"]), ("Enter", ["enter"]), ("ctrl+shift+t", ["ctrl", "shift", "t"]),
    ("escape", ["esc"]), ("alt+f4", ["alt", "f4"]),
])
def test_parse_keys_accepts_normal_shortcuts(keys, expected):
    assert parse_keys(keys) == expected


@pytest.mark.parametrize("keys", [
    "win+r", "winleft+r", "ctrl+alt+delete", "ctrl+shift+esc", "", "ctrl+", "ctrl+ctrl", "ctrl+shift",
    "a+b+c+d+e", "command+q", "printscreen", "ctrl+{enter}",
])
def test_parse_keys_refuses_dangerous_or_odd_input(keys):
    with pytest.raises(HelperError):
        parse_keys(keys)


def test_text_and_points_are_bounded():
    assert check_text("नमस्ते\nline two") == "नमस्ते\nline two"
    for bad in ["", "x" * 2001, "bell\x07", None]:
        with pytest.raises(HelperError):
            check_text(bad)
    assert point_in_window((100, 100, 500, 400), 10, 20) == (110, 120)
    for x, y in [(-1, 0), (400, 0), (0, 300), (1000, 1000)]:
        with pytest.raises(HelperError):
            point_in_window((100, 100, 500, 400), x, y)
    with pytest.raises(HelperError):
        point_in_window(None, 1, 1)


def test_stop_switch_needs_two_esc_presses_within_a_second():
    now = [0.0]
    stop = StopSwitch(clock=lambda: now[0])
    stop.key_pressed("esc")
    now[0] = 2.0
    stop.key_pressed("esc")
    assert not stop.stopped          # too far apart
    now[0] = 2.5
    stop.key_pressed("a")
    stop.key_pressed("esc")
    assert stop.stopped
    stop.reset()
    assert not stop.stopped


def test_escape_send_keys_types_special_characters_literally():
    assert escape_send_keys("a+b {x} 100% ~(y)^") == "a{+}b {{}x{}} 100{%} {~}{(}y{)}{^}"


# ---------------------------------------------------------------- actions

def test_click_focuses_the_window_then_clicks_the_element():
    actions, _, _, log, _ = setup()
    result = actions.click({"title": "Notepad", "element": "Save", "controlType": "Button"})
    assert log == ["focus:Notes.txt - Notepad", "click:Save"]
    assert result["message"] == 'Clicked "Save" (Button) in "Notes.txt - Notepad".'


def test_actions_refuse_apps_not_allowed_and_do_nothing():
    actions, _, _, log, _ = setup(apps=("notepad",))
    with pytest.raises(HelperError) as refused:
        actions.click({"title": "Gmail - Google Chrome", "element": "Send"})
    assert refused.value.code == "not_allowed"
    actions_off, _, _, log_off, _ = setup(apps=())
    with pytest.raises(HelperError):
        actions_off.type_text({"title": "Notepad", "text": "hi"})
    assert log == [] and log_off == []


def test_nothing_happens_if_the_window_will_not_come_to_the_front():
    actions, _, _, log, _ = setup(foreground_after_focus=False)
    with pytest.raises(HelperError) as failed:
        actions.type_text({"title": "Notepad", "text": "hi"})
    assert "front" in failed.value.message
    assert not any(entry.startswith("type:") for entry in log)


def test_stop_key_blocks_actions_even_mid_action():
    actions, _, window, log, stop = setup()
    stop.stop()
    with pytest.raises(HelperError) as stopped:
        actions.click({"title": "Notepad", "element": "Save"})
    assert stopped.value.code == "stopped" and log == []

    stop.reset()
    window.on_focus = stop.stop           # Esc Esc pressed while the window was being focused
    with pytest.raises(HelperError):
        actions.press_keys({"title": "Notepad", "keys": "ctrl+s"})
    assert not any(entry.startswith("hotkey") for entry in log)


def test_disabled_elements_and_password_boxes_are_refused():
    actions, _, _, log, _ = setup()
    with pytest.raises(HelperError):
        actions.click({"title": "Notepad", "element": "Close"})
    with pytest.raises(HelperError) as password:
        actions.type_text({"title": "Notepad", "text": "hunter2", "element": "Password"})
    assert password.value.code == "not_allowed"
    assert log == []


def test_type_press_mouse_and_scroll():
    actions, _, _, log, _ = setup()
    actions.type_text({"title": "Notepad", "text": "hello", "element": "Text editor"})
    assert log[-3:] == ["focus:Notes.txt - Notepad", "focus:Text editor", "type:hello"]
    actions.press_keys({"title": "Notepad", "keys": "ctrl+s"})
    assert log[-1] == "hotkey:ctrl+s"
    actions.mouse_click({"title": "Notepad", "x": 10, "y": 20, "double": True})
    assert log[-1] == "mouse:110,120,left,2"
    with pytest.raises(HelperError):
        actions.mouse_click({"title": "Notepad", "x": 9999, "y": 1})
    actions.scroll({"title": "Notepad", "amount": -3})
    assert log[-1] == "scroll:-3,300,250"
    for bad in [{"title": "Notepad", "amount": 0}, {"title": "Notepad", "amount": 50}, {"title": "Notepad", "amount": True}]:
        with pytest.raises(HelperError):
            actions.scroll(bad)


# ---------------------------------------------------------------- OCR and voice

def test_ocr_reads_lines_in_reading_order():
    class Reader:
        def readtext(self, image):
            return [([[50, 40], [90, 40], [90, 50], [50, 50]], "second", 0.91),
                    ([[5, 5], [40, 5], [40, 15], [5, 15]], "first", 0.987)]

    grabbed = []
    ocr = Ocr(["en"], screenshot=lambda region: grabbed.append(region) or "img", reader_factory=lambda langs: Reader())
    _, backend, *_ = setup()
    result = ocr.read_window(backend, "Notepad")
    assert grabbed == [(100, 100, 400, 300)]
    assert [line["text"] for line in result["lines"]] == ["first", "second"]
    assert result["lines"][0] == {"text": "first", "confidence": 0.99, "rect": [5, 5, 35, 10]}


def test_ocr_and_voice_explain_how_to_install_when_missing():
    _, backend, *_ = setup()
    with pytest.raises(HelperError) as ocr_missing:
        Ocr(["en"], screenshot=lambda region: "img").read_window(backend, "Notepad")
    assert ocr_missing.value.code == "not_installed"
    with pytest.raises(HelperError) as voice_missing:
        Voice().listen({"seconds": 2})
    assert voice_missing.value.code == "not_installed"


def test_voice_records_then_transcribes():
    class Segment:
        def __init__(self, text):
            self.text = text

    class Info:
        language = "en"

    class Model:
        def transcribe(self, audio, **options):
            assert options["vad_filter"] is True
            return iter([Segment(" list my "), Segment("downloads ")]), Info()

    order = []
    voice = Voice("base", None, recorder=lambda seconds: order.append(("record", seconds)) or [0.0],
                  model_factory=lambda size: order.append(("load", size)) or Model())
    assert voice.listen({"seconds": 3}) == {"text": "list my downloads", "language": "en"}
    assert order == [("load", "base"), ("record", 3.0)]   # model ready before you speak
    for bad in [0, 31, "5", True]:
        with pytest.raises(HelperError):
            voice.listen({"seconds": bad})


# ---------------------------------------------------------------- server

def test_server_methods_and_failsafe():
    log: list = []
    window = notepad(log)

    class FailSafeException(Exception):
        pass

    class CornerDriver(FakeDriver):
        def hotkey(self, keys):
            raise FailSafeException()

    stop = StopSwitch()
    handlers = build_handlers(lambda: FakeBackend([window]), lambda: CornerDriver(log), stop, AppAllowlist(["notepad"]),
                              Ocr(["en"]), Voice(), feature_flags={"screen": True})
    assert set(handlers) == {"ping", "status", "list_windows", "read_window", "ocr_window", "click", "type_text",
                             "press_keys", "mouse_click", "scroll", "reset_stop", "listen"}
    assert handlers["status"]({}) == {"features": {"screen": True}, "stopped": False, "allowedApps": ["notepad"]}
    with pytest.raises(HelperError) as corner:
        handlers["press_keys"]({"title": "Notepad", "keys": "ctrl+s"})
    assert corner.value.code == "stopped" and stop.stopped
    assert handlers["reset_stop"]({}) == {"stopped": False} and not stop.stopped
    with pytest.raises(HelperError):
        handlers["read_window"]({"title": "Notepad", "maxElements": "lots"})


# ---------------------------------------------------------------- loading
def test_a_broken_package_says_what_failed(monkeypatch, capsys):
    import builtins

    from nexa_helper import server
    from nexa_helper.errors import HelperError

    real_import = builtins.__import__

    def fake_import(name, *args, **kwargs):
        if name == "uia_backend" or name.endswith("uia_backend"):
            raise ImportError("cannot import name 'COMError' from 'comtypes'", name="comtypes")
        if name == "input_driver" or name.endswith("input_driver"):
            raise ModuleNotFoundError("No module named 'pyautogui'", name="pyautogui")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    try:
        server._real_backend()
    except HelperError as error:
        assert error.code == "not_installed"
        assert "failed to load: cannot import name 'COMError'" in str(error)
    else:
        raise AssertionError("expected HelperError")
    assert "retrying" in capsys.readouterr().err
    try:
        server._real_driver()
    except HelperError as error:
        assert "missing (pyautogui)" in str(error)
    else:
        raise AssertionError("expected HelperError")
