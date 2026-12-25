"""In-memory store standing in for the bank's database."""


class Session:
    def __init__(self):
        self.users = {}
        self.payments = {}
        self.audit_log = []
        self.commits = 0

    def commit(self):
        self.commits += 1


db = Session()
