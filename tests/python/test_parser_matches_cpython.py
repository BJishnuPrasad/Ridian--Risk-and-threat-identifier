"""Checks Ridian's Python analysis against CPython's own `ast` module.

Forge runs on Node.js, so Ridian parses Python with a JavaScript grammar. These tests extract the same
facts with `ast` and compare the two, over the demo repository and a sample of the standard library.
"""

import ast
import json
import subprocess
import sysconfig
from pathlib import Path

import pytest

HERE = Path(__file__).parent
DEMO = HERE.parent.parent / "demo"
STDLIB = Path(sysconfig.get_paths()["stdlib"])
SAMPLE = """argparse ast bisect calendar cmd codecs collections/__init__ configparser contextlib copy csv dataclasses
datetime decimal difflib dis email/message enum fileinput fractions functools gettext glob graphlib gzip heapq
html/parser http/client imaplib inspect ipaddress json/decoder logging/__init__ mailbox mimetypes netrc optparse
pathlib/_local pickle platform plistlib pprint queue random sched selectors shelve shlex shutil smtplib socket
sqlite3/dump ssl statistics string subprocess tarfile tempfile textwrap threading timeit tokenize traceback
typing unittest/case unittest/mock urllib/parse urllib/request uuid warnings wave weakref webbrowser zipfile/__init__""".split()

FILES = sorted(DEMO.rglob("*.py")) + [HERE / "syntax_sample.py"] + [
    path for path in (STDLIB / f"{name}.py" for name in SAMPLE) if path.exists()
]


def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{dotted(node.value)}.{node.attr}"
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "super":
        return "super"
    return "?"


class Facts(ast.NodeVisitor):
    def __init__(self):
        self.imports, self.functions, self.classes, self.module_calls = [], {}, {}, []
        self.path, self.fn = [], None

    def bump(self, by=1):
        if self.fn:
            self.fn["complexity"] += by

    def visit_Import(self, node):
        self.imports += [(a.name, 0, None, a.asname, node.lineno) for a in node.names]

    def visit_ImportFrom(self, node):
        self.imports += [(node.module or "", node.level, a.name, a.asname, node.lineno) for a in node.names]

    def visit_ClassDef(self, node):
        for child in [*node.decorator_list, *node.bases, *node.keywords]:
            self.visit(child)
        self.path.append(node.name)
        self.classes[(".".join(self.path), node.lineno)] = [dotted(b) for b in node.bases if dotted(b) != "?"]
        outer, self.in_class = getattr(self, "in_class", False), True
        for child in node.body:
            self.visit(child)
        self.in_class = outer
        self.path.pop()

    def visit_FunctionDef(self, node):
        for child in [*node.decorator_list, *node.args.defaults, *filter(None, node.args.kw_defaults)]:
            self.visit(child)
        args = [*node.args.posonlyargs, *node.args.args]
        required = [a.arg for a in args[: len(args) - len(node.args.defaults)]]
        static = any(isinstance(d, ast.Name) and d.id == "staticmethod" for d in node.decorator_list)
        if getattr(self, "in_class", False) and not static and args:
            required = required[1:]
        required += [a.arg for a, d in zip(node.args.kwonlyargs, node.args.kw_defaults) if d is None]
        self.path.append(node.name)
        outer, outer_class = self.fn, getattr(self, "in_class", False)
        self.fn = {"complexity": 1, "calls": [], "required": required, "end": node.end_lineno}
        self.functions[(".".join(self.path), node.lineno)] = self.fn
        self.in_class = False
        for child in node.body:
            self.visit(child)
        self.fn, self.in_class = outer, outer_class
        self.path.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Call(self, node):
        (self.fn["calls"] if self.fn else self.module_calls).append((dotted(node.func), node.lineno))
        self.generic_visit(node)

    def branch(self, node):
        self.bump()
        self.generic_visit(node)

    visit_If = visit_For = visit_AsyncFor = visit_While = visit_IfExp = branch
    visit_ExceptHandler = visit_match_case = branch

    def visit_BoolOp(self, node):
        self.bump(len(node.values) - 1)
        self.generic_visit(node)

    def visit_comprehension(self, node):
        self.bump(1 + len(node.ifs))
        self.generic_visit(node)

    # Annotations are not executed calls, and Ridian does not read them.
    def visit_AnnAssign(self, node):
        self.visit(node.target)
        if node.value:
            self.visit(node.value)


@pytest.fixture(scope="session")
def ours():
    run = subprocess.run(
        ["node", str(HERE / "facts.mjs")], input=json.dumps([str(f) for f in FILES]), capture_output=True, text=True, check=True
    )
    return dict(zip(FILES, json.loads(run.stdout)))


@pytest.mark.parametrize("path", FILES, ids=lambda p: str(p.name if STDLIB in p.parents else p.relative_to(HERE.parent.parent)))
def test_same_facts_as_ast(ours, path):
    mine = ours[path]
    reference = Facts()
    reference.visit(ast.parse(path.read_text(encoding="utf-8")))

    assert sorted((i["module"], i["level"], i["name"] or "", i["alias"] or "", i["line"]) for i in mine["imports"]) == sorted(
        (m, l, n or "", a or "", line) for m, l, n, a, line in reference.imports
    )
    assert {(c["name"], c["startLine"]): c["bases"] for c in mine["classes"]} == reference.classes
    functions = {(f["qualname"], f["startLine"]): f for f in mine["functions"]}
    assert functions.keys() == reference.functions.keys()
    for key, expected in reference.functions.items():
        found = functions[key]
        assert sorted(c["callee"] for c in found["calls"]) == sorted(c for c, _ in expected["calls"]), key
        assert found["complexity"] == expected["complexity"], key
        assert found["required"] == expected["required"], key
        assert found["endLine"] == expected["end"], key
    assert sorted(c["callee"] for c in mine["moduleCalls"]) == sorted(c for c, _ in reference.module_calls)
