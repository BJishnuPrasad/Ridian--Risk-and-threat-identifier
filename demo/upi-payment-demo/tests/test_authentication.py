import pytest

from authentication import AuthError, change_pin, login
from store import store


def test_login_with_wrong_pin_is_refused():
    with pytest.raises(AuthError):
        login("u1", "0000")


def test_change_pin_without_current_pin_is_refused():
    with pytest.raises(AuthError):
        change_pin("u1", "0000", "9999")


def test_change_pin_ends_old_sessions():
    token = login("u1", "1234")
    change_pin("u1", "1234", "9999")
    assert token not in store.sessions
