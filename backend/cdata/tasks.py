"""Ordered task catalog, alias resolution, and conflict rules for `cdata`."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class TaskSpec:
    """Static definition of one runnable Chronos DB task."""

    step: str                       # Display step label: '1', '1.1'..'1.8', '2'..'7'
    key: str                        # Canonical slug stored in ops.cdata_tasks.task_key
    host_group: str                 # Concurrency scope (max 1 active task per host_group)
    kind: str                       # 'schools_all' | 'school' | 'misprofesores' | 'cedula'
    short_desc: str                 # Concise description shown in `cdata t`
    target: str = ""                # School slug or misprofesores --step name
    aliases: tuple[str, ...] = ()
    requires: tuple[str, ...] = ()  # Human-readable prerequisite hint
    conflicts_with: tuple[str, ...] = ()


SCHOOL_TASKS: tuple[TaskSpec, ...] = (
    TaskSpec(
        step="1.1",
        key="fingenieria",
        host_group="fingenieria",
        kind="school",
        target="fingenieria",
        short_desc="Facultad de Ingeniería (static JS + live quota, L+ labs)",
        aliases=("1.1", "fi", "ingenieria"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.2",
        key="fciencias",
        host_group="fciencias",
        kind="school",
        target="fciencias",
        short_desc="Facultad de Ciencias (Drupal JSON, helpers, live quota)",
        aliases=("1.2", "fc", "ciencias"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.3",
        key="ffilosofia",
        host_group="ffilosofia",
        kind="school",
        target="ffilosofia",
        short_desc="Facultad de Filosofía y Letras (AYDTE. helpers, syllabus PDFs)",
        aliases=("1.3", "ffyl", "filosofia"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.4",
        key="fpoliticas",
        host_group="fpoliticas",
        kind="school",
        target="fpoliticas",
        short_desc="FCPyS (7 areas, ISO-8859-1, live Insc./Disp. quota)",
        aliases=("1.4", "fcpys", "politicas"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.5",
        key="fsocial",
        host_group="fsocial",
        kind="school",
        target="fsocial",
        short_desc="ENTS (single SSR dump, all modalities & shifts)",
        aliases=("1.5", "ents", "social"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.6",
        key="fes_acatlan",
        host_group="fes_acatlan",
        kind="school",
        target="fes_acatlan",
        short_desc="FES Acatlán (3-step ASP cookie session, multi-block)",
        aliases=("1.6", "acatlan", "fes-acatlan"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.7",
        key="fes_aragon",
        host_group="fes_aragon",
        kind="school",
        target="fes_aragon",
        short_desc="FES Aragón (direct JSON API, static cupo)",
        aliases=("1.7", "aragon", "fes-aragon"),
        conflicts_with=("schools",),
    ),
    TaskSpec(
        step="1.8",
        key="fes_zaragoza",
        host_group="fes_zaragoza",
        kind="school",
        target="fes_zaragoza",
        short_desc="FES Zaragoza (SAEF FullCalendar JSON, lab sub-sections)",
        aliases=("1.8", "zaragoza", "fes-zaragoza"),
        conflicts_with=("schools",),
    ),
)

ALL_SCHOOL_KEYS = tuple(t.key for t in SCHOOL_TASKS)

FULL_PIPELINE_KEYS: tuple[str, ...] = (
    "schools",
    "mp-universities",
    "mp-link-institutions",
    "mp-professors",
    "mp-link-professors",
    "mp-profiles",
    "cedula",
)

TASK_CATALOG: tuple[TaskSpec, ...] = (
    TaskSpec(
        step="1",
        key="schools",
        host_group="unam_schools_all",
        kind="schools_all",
        target="all",
        short_desc="All 8 UNAM official schedules sequentially (-> official.*)",
        aliases=("1", "schools-all", "all-schools"),
        conflicts_with=ALL_SCHOOL_KEYS,
    ),
    *SCHOOL_TASKS,
    TaskSpec(
        step="2",
        key="mp-universities",
        host_group="misprofesores",
        kind="misprofesores",
        target="universities",
        short_desc="Download MisProfesores university index (-> augmented.mp_universities)",
        aliases=("2", "mp_universities", "mp-univs"),
    ),
    TaskSpec(
        step="3",
        key="mp-link-institutions",
        host_group="db_link_mp_inst",
        kind="misprofesores",
        target="link-institutions",
        short_desc="Fuzzy-link official institutions <-> MP universities (pg_trgm)",
        aliases=("3", "mp_link_institutions", "mp-link-inst"),
        requires=("mp-universities",),
    ),
    TaskSpec(
        step="4",
        key="mp-professors",
        host_group="misprofesores",
        kind="misprofesores",
        target="professors",
        short_desc="Download MP professor lists for linked UNAM universities only",
        aliases=("4", "mp_professors", "mp-profs"),
        requires=("mp-link-institutions",),
    ),
    TaskSpec(
        step="5",
        key="mp-link-professors",
        host_group="db_link_mp_prof",
        kind="misprofesores",
        target="link-professors",
        short_desc="Fuzzy-link official instructors <-> MP professor listings",
        aliases=("5", "mp_link_professors", "mp-link-profs"),
        requires=("schools", "mp-professors"),
    ),
    TaskSpec(
        step="6",
        key="mp-profiles",
        host_group="misprofesores",
        kind="misprofesores",
        target="profiles",
        short_desc="Fetch full MP profiles/reviews & merge duplicates with source slugs",
        aliases=("6", "mp_profiles", "mp-merge"),
        requires=("mp-link-professors",),
    ),
    TaskSpec(
        step="7",
        key="cedula",
        host_group="sep_cedula",
        kind="cedula",
        target="all",
        short_desc="SEP Cédula Profesional: fetch, disambiguate & link LICENCIATURA EN",
        aliases=("7", "7-8", "sep", "sep-cedula", "cedulas"),
        requires=("schools",),
    ),
)

TASKS_BY_KEY: dict[str, TaskSpec] = {t.key: t for t in TASK_CATALOG}

_ALIAS_MAP: dict[str, TaskSpec] = {}
for _spec in TASK_CATALOG:
    _ALIAS_MAP[_spec.key.lower()] = _spec
    _ALIAS_MAP[_spec.step.lower()] = _spec
    for _alias in _spec.aliases:
        _ALIAS_MAP[_alias.lower()] = _spec


def resolve_task(name: str) -> TaskSpec:
    """Resolve a step number, slug, or alias into its canonical TaskSpec."""
    normalized = name.strip().lower()
    if normalized in _ALIAS_MAP:
        return _ALIAS_MAP[normalized]
    alt = normalized.replace("_", "-")
    if alt in _ALIAS_MAP:
        return _ALIAS_MAP[alt]
    alt_u = normalized.replace("-", "_")
    if alt_u in _ALIAS_MAP:
        return _ALIAS_MAP[alt_u]
    raise KeyError(
        f"Unknown task '{name}'. Run 'cdata t' to list all available tasks."
    )


def tasks_conflict(a: TaskSpec, b: TaskSpec) -> str | None:
    """Return a conflict reason if `a` and `b` cannot run concurrently (without queueing)."""
    if a.key == b.key:
        return f"already started: {a.key}"
    if b.key in a.conflicts_with or a.key in b.conflicts_with:
        return f"already started (conflicts with {b.key})"
    if a.host_group == b.host_group:
        return f"source '{a.host_group}' busy with {b.key}; use --seq or --after to queue"
    return None
