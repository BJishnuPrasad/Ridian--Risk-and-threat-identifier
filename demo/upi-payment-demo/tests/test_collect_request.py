import pytest

from upi_collect import CollectError, approve_collect_request, collect_summary, receive_collect_request


def test_unapproved_collect_request_is_not_paid():
    request = receive_collect_request("u1", "teashop@demo", 2000)
    with pytest.raises(CollectError):
        approve_collect_request(request.id, "u1", False)


def test_unknown_sender_gets_a_warning():
    request = receive_collect_request("u1", "asha@demo", 2000)
    assert collect_summary(request.id)["warning"]


def test_approved_collect_request_is_paid():
    request = receive_collect_request("u1", "teashop@demo", 2000)
    assert approve_collect_request(request.id, "u1", True).status == "settled"
