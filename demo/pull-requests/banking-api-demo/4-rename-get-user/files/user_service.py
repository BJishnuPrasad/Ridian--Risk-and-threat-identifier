from authentication import hash_password, reset_password
from database import db
from models import User


def find_user(user_id):
    return db.users.get(user_id)


def register_user(user_id, email, mobile, password):
    user = User(user_id, email, mobile, hash_password(password))
    db.users[user_id] = user
    db.commit()
    return user


def change_password(user_id, current_password, new_password):
    user = find_user(user_id)
    reset_password(user, current_password, new_password)
    db.audit_log.append(("password_changed", user_id))


def deactivate_user(user_id):
    find_user(user_id).active = False
    db.commit()
