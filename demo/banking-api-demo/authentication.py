"""Sign-in, one-time passcodes and password changes."""

import hashlib
import hmac
import secrets

from database import db


class InvalidCredentials(Exception):
    pass


class InvalidOtp(Exception):
    pass


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 200_000)
    return f"{salt}${digest.hex()}"


def check_password(user, password):
    salt, _, _ = user.password.partition("$")
    return hmac.compare_digest(user.password, hash_password(password, salt))


def send_otp(user):
    user.login_otp = f"{secrets.randbelow(1_000_000):06d}"
    db.commit()
    return user.login_otp


def verify_otp(user, code):
    if not user.login_otp or not hmac.compare_digest(user.login_otp, code):
        raise InvalidOtp("The code is wrong or has expired")
    user.login_otp = None
    db.commit()


def login(user, password, code):
    if not user.active or not check_password(user, password):
        raise InvalidCredentials("Email or password is wrong")
    verify_otp(user, code)
    return secrets.token_urlsafe(32)


def reset_password(user, current_password, new_password):
    if not check_password(user, current_password):
        raise InvalidCredentials("Current password is wrong")
    user.password = hash_password(new_password)
    db.commit()
