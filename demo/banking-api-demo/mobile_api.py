"""Endpoints used by the mobile app."""

from api_routes import post_login, post_payment


def mobile_login(body):
    status, reply = post_login(body)
    return status, {**reply, "client": "mobile"}


def mobile_pay(body):
    return post_payment(body)
