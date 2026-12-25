import pytest

import authentication
from models import User


@pytest.fixture
def user():
    return User("u1", "sam@example.com", "+440000000000", authentication.hash_password("old-password"))


def test_login_needs_a_valid_otp(user):
    code = authentication.send_otp(user)
    assert authentication.login(user, "old-password", code)


def test_login_rejects_a_wrong_otp(user):
    authentication.send_otp(user)
    with pytest.raises(authentication.InvalidOtp):
        authentication.login(user, "old-password", "not-it")


def test_check_password(user):
    assert authentication.check_password(user, "old-password")
    assert not authentication.check_password(user, "nope")
