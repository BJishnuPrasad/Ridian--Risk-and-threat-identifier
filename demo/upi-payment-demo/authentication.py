import hashlib
import hmac
import secrets

from store import store


class AuthError(Exception):
    pass


def hash_pin(pin, salt="demo-only"):
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), salt.encode(), 10_000).hex()


def verify_pin(user_id, pin):
    user = store.users.get(user_id)
    if user is None or not hmac.compare_digest(user.pin_hash, hash_pin(pin)):
        raise AuthError("The PIN is wrong")


def login(user_id, pin):
    verify_pin(user_id, pin)
    token = secrets.token_urlsafe(16)
    store.sessions[token] = user_id
    return token


def revoke_sessions(user_id):
    store.sessions = {token: owner for token, owner in store.sessions.items() if owner != user_id}


def change_pin(user_id, current_pin, new_pin):
    verify_pin(user_id, current_pin)
    store.users[user_id].pin_hash = hash_pin(new_pin)
    revoke_sessions(user_id)
