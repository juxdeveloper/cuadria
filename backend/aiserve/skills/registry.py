"""Registry of all 12 Cuadrix screen/context profiles + `out_of_scope` guard."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class SkillSpec:
    id: str
    label: str
    manual: str
    default_budget_chars: int
    needs_vector: bool
    needs_current_professor: bool = False
    needs_current_schedule: bool = False
    needs_compare_professors: bool = False


SKILLS: dict[str, SkillSpec] = {
    "out_of_scope": SkillSpec(
        id="out_of_scope",
        label="Fuera de alcance",
        manual="",
        default_budget_chars=0,
        needs_vector=False,
    ),
    "landing_guide": SkillSpec(
        id="landing_guide",
        label="Landing y bienvenida",
        manual="Pantalla de inicio de Cuadria. Explica de forma breve qué es Cuadria (generador de horarios UNAM sin traslapes, cupos en vivo, análisis IA, cédulas SEP, PDF y modo offline PWA) y cómo entrar.",
        default_budget_chars=1100,
        needs_vector=True,
    ),
    "faculty_select": SkillSpec(
        id="faculty_select",
        label="Selección de facultad",
        manual="Pantalla de selección de facultad. Ayuda a elegir la facultad UNAM correcta e indica cuáles soportan cupos en vivo.",
        default_budget_chars=1300,
        needs_vector=False,
    ),
    "academic_preload": SkillSpec(
        id="academic_preload",
        label="Datos académicos",
        manual="Pantalla de carrera, plan, campo de profundización y semestre. Aclara que el campo de profundización solo aparece en semestres donde cambian las materias, y que re-elegir el mismo semestre conserva ediciones.",
        default_budget_chars=1600,
        needs_vector=True,
    ),
    "subject_picker": SkillSpec(
        id="subject_picker",
        label="Selección de materias",
        manual="Pantalla de selección de materias. Ayuda a buscar materias, entender laboratorios ligados, priorizar por niveles/empates y avanzar a ajustes.",
        default_budget_chars=2000,
        needs_vector=True,
    ),
    "generator_options": SkillSpec(
        id="generator_options",
        label="Ajustes del generador",
        manual="Pantalla de filtros y restricciones (forzar/bloquear profesores o grupos, bloquear horas, huecos libres, min/max materias por día, ayudantes, peso Cuadrix vs manual, solo con cupo). Explica los filtros activos y causas si salen 0 horarios.",
        default_budget_chars=2000,
        needs_vector=True,
    ),
    "schedule_results": SkillSpec(
        id="schedule_results",
        label="Resultados de horario",
        manual="Pantalla de resultados estilo Reels. Responde sobre la opción de horario ACTUAL en pantalla: sus profesores, materias, huecos, días, ventajas, contras y forma de evaluación.",
        default_budget_chars=20000,
        needs_vector=False,
        needs_current_schedule=True,
    ),
    "schedule_compare": SkillSpec(
        id="schedule_compare",
        label="Comparar horarios",
        manual="Comparativa lado a lado de dos opciones de horario. Contrasta score global, huecos libres, días usados, profesores y carga de evaluación de forma directa y estructurada.",
        default_budget_chars=64000,
        needs_vector=False,
        needs_current_schedule=True,
    ),
    "catalog_browse": SkillSpec(
        id="catalog_browse",
        label="Catálogo de profesores",
        manual="Pantalla de catálogo de profesores. Ayuda a buscar, filtrar y elegir los mejores profesores (siempre mayor = mejor en calidad, facilidad y evaluación).",
        default_budget_chars=18000,
        needs_vector=True,
    ),
    "professor_compare": SkillSpec(
        id="professor_compare",
        label="Comparar profesores",
        manual="Comparativa de 2 profesores. Contrasta calidad, facilidad, claridad, justicia al evaluar, apoyo, ambiente, exámenes, tareas, trabajo en clase, asistencia (informativa), evaluación esperada, pros/contras y reseñas clave.",
        default_budget_chars=16000,
        needs_vector=False,
        needs_compare_professors=True,
    ),
    "professor_profile": SkillSpec(
        id="professor_profile",
        label="Perfil de profesor",
        manual="Pantalla de perfil detallado de un profesor. Responde enfocado en ESTE docente: pilares de calidad y facilidad, forma de evaluación, asistencia, ventajas, desventajas y reseñas clave.",
        default_budget_chars=12000,
        needs_vector=False,
        needs_current_professor=True,
    ),
    "collections_history": SkillSpec(
        id="collections_history",
        label="Colecciones e historial",
        manual="Pantalla de colecciones e historial. Ayuda a organizar horarios en carpetas, presets de ajustes, exportar PDF o revisar horarios guardados.",
        default_budget_chars=1600,
        needs_vector=True,
    ),
    "app_help_general": SkillSpec(
        id="app_help_general",
        label="Ayuda general Cuadria",
        manual="Ayuda general sobre Cuadria, su metodología de calificación (mayor = mejor), privacidad, bóveda cifrada offline, créditos y uso diario.",
        default_budget_chars=1800,
        needs_vector=True,
    ),
}

ALL_SKILL_IDS: tuple[str, ...] = tuple(SKILLS.keys())


def get_skill(skill_id: str) -> SkillSpec:
    return SKILLS.get(skill_id, SKILLS["app_help_general"])


def route_to_default_skill(route: str | None, snapshot: dict | None = None) -> str:
    snap = snapshot or {}
    if snap.get("comparingSchedules"):
        return "schedule_compare"
    if snap.get("comparingProfessors") or (
        isinstance(snap.get("compareProfessorIds"), list)
        and len(snap["compareProfessorIds"]) >= 2
    ):
        return "professor_compare"
    r = (route or "").strip().lower()
    if r.startswith("/app/profesor/"):
        return "professor_profile"
    if r.startswith("/app/generador/resultados"):
        return "schedule_results"
    if r.startswith("/app/generador/opciones"):
        return "generator_options"
    if r.startswith("/app/generador/materias"):
        return "subject_picker"
    if r.startswith("/app/generador/academico"):
        return "academic_preload"
    if r.startswith("/app/generador/facultad"):
        return "faculty_select"
    if r.startswith("/app/catalogo"):
        return "catalog_browse"
    if r.startswith("/app/colecciones") or r.startswith("/app/guardados"):
        return "collections_history"
    if r in ("", "/", "/welcome", "/login"):
        return "landing_guide"
    return "app_help_general"
