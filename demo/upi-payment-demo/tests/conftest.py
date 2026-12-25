import pytest

from authentication import hash_pin
from store import User, store


@pytest.fixture(autouse=True)
def fresh_store():
    store.reset()
    store.users["u1"] = User("u1", "Demo User", "0000000000", hash_pin("1234"), trusted_vpas={"teashop@demo"})
    store.users["u2"] = User("u2", "Other User", "0000000001", hash_pin("4321"))
