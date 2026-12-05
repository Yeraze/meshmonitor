"""#6732: announce app_data that is not readable text must not become a display name."""

from __future__ import annotations

import RNS.vendor.umsgpack as umsgpack

from meshmonitor_rns_bridge.rns_manager import _decode_display_name


def _pn_app_data(name=None):
    metadata = {0xFE: "lxmd", 0x00: "1.3.1"}
    if name is not None:
        metadata[0x01] = name.encode("utf-8")
    return umsgpack.packb([False, 1765000000, True, 256, 10240, [16, 3, 18], metadata, [16, 3, 18]])


def test_lxmf_delivery_msgpack_name():
    data = umsgpack.packb([b"Kevin", 8, [0]])
    assert _decode_display_name("lxmf", ("delivery",), data) == "Kevin"


def test_lxmf_delivery_legacy_raw_name():
    assert _decode_display_name("lxmf", ("delivery",), b"Stuart") == "Stuart"


def test_lxmf_delivery_anonymous_is_none():
    data = umsgpack.packb([None, 8])
    assert _decode_display_name("lxmf", ("delivery",), data) is None


def test_lxmf_delivery_truncated_msgpack_is_none():
    data = umsgpack.packb([b"Kevin", 8])[:-3]
    assert _decode_display_name("lxmf", ("delivery",), data) is None


def test_lxmf_propagation_name_from_metadata():
    assert _decode_display_name("lxmf", ("propagation",), _pn_app_data("Hub PN")) == "Hub PN"


def test_lxmf_propagation_without_name_is_none():
    # Previously rendered as binary garbage containing "lxmd 1.3.1".
    assert _decode_display_name("lxmf", ("propagation",), _pn_app_data()) is None


def test_nomadnetwork_plain_name():
    assert _decode_display_name("nomadnetwork", ("node",), b"Fieldbox board") == "Fieldbox board"


def test_text_followed_by_binary_is_none():
    data = b"Fieldbox board" + bytes([0x92, 0xC4, 0xFF, 0x01, 0x80])
    assert _decode_display_name("nomadnetwork", ("node",), data) is None


def test_unknown_aspect_binary_is_none():
    # Shape of an RNS 1.6 interface-discovery announce: flags byte + msgpack + stamp.
    payload = bytes([0x00]) + umsgpack.packb({0xFF: "BackboneInterface", 0xFD: "RNS"}) + bytes(range(200, 232))
    assert _decode_display_name(None, None, payload) is None


def test_control_characters_rejected():
    assert _decode_display_name(None, None, b"abc\x01def") is None


def test_nul_cuts_and_whitespace_collapses():
    assert _decode_display_name("nomadnetwork", ("node",), b"  My\tNode\x00junk") == "My Node"


def test_empty_is_none():
    assert _decode_display_name("lxmf", ("delivery",), b"") is None
    assert _decode_display_name("lxmf", ("delivery",), None) is None
