"""Compact, high-signal document builders for Cuadrix pgvector RAG indexing."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import re
from typing import Any

import psycopg

from ragdata.rate_limiter import estimate_tokens


@dataclass
class RagDoc:
    source_type: str  # 'professor_insight' | 'subject_overview' | 'career_plan_guide' | 'app_manual'
    source_id: str
    content: str
    content_hash: str
    tokens_est: int
    institution_id: int | None = None
    subject_id: int | None = None
    instructor_id: int | None = None
    metadata: dict[str, Any] | None = None


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:32]


def _trim(s: Any, max_len: int) -> str:
    if not s:
        return ""
    clean = re.sub(r"\s+", " ", str(s)).strip()
    return clean if len(clean) <= max_len else clean[: max_len - 1].rstrip() + "…"


APP_MANUAL_DOCS: list[tuple[str, str]] = [
    ("landing_guide", "Cuadria es una plataforma gratuita hecha por estudiantes para generar horarios UNAM sin traslapes. Incluye generador estilo Reels, cupos en vivo en facultades compatibles, análisis IA de profesores, cédulas SEP, colecciones, exportación a PDF y soporte PWA sin conexión."),
    ("faculty_select", "Pantalla Selección de Facultad: permite elegir entre las facultades UNAM disponibles (Ciencias, Ingeniería, FCPyS, Filosofía y Letras, FES Acatlán, FES Aragón, FES Zaragoza, ENTS). Los cupos en tiempo real se indican por facultad."),
    ("academic_preload", "Pantalla Tus Datos Académicos (opcional): permite elegir carrera, plan de estudios, campo de profundización (solo aparece en los semestres donde realmente cambian las materias) y semestre para precargar materias. Re-elegir el mismo semestre conserva tus ediciones; elegir otro reemplaza la precarga."),
    ("subject_picker", "Pantalla Selección de Materias: permite buscar y agregar materias y laboratorios ligados, priorizar materias por niveles de importancia (bloques/empates) y avanzar a los ajustes del generador."),
    ("generator_options", "Pantalla Ajustes del Horario: incluye filtros para forzar o bloquear profesores y grupos, bloquear rangos de horas en la cuadrícula semanal, limitar huecos libres, definir mínimo/máximo de materias por día, considerar ayudantes, ponderar el peso de Cuadrix vs ranking manual y filtrar solo grupos con cupo."),
    ("schedule_results", "Pantalla Resultados de Horario: muestra las mejores combinaciones absolutas ordenadas por puntuación sin traslapes. Permite navegar estilo Reels, guardar en Colecciones, comparar dos horarios, ver el directorio de profesores, compartir enlace y exportar PDF."),
    ("schedule_compare", "Comparar Horarios: permite seleccionar dos opciones de horario para comparar lado a lado puntuación global, horas libres (huecos), días usados, profesores y carga de evaluación."),
    ("catalog_browse", "Pantalla Catálogo de Profesores: permite buscar docentes por nombre o materia y filtrar por carrera, plan, puntuación real, dificultad/facilidad, asistencia, cédula SEP, cupo disponible y exclusión de ayudantes."),
    ("professor_profile", "Pantalla Perfil de Profesor: muestra calificación global (DynamicStar), resumen de MisProfesores, Ventajas y Desventajas (colapsables), Forma de Evaluación (expandible por componente o global), Asistencia, Calidad de Profesor y Facilidad de la clase (ambas con pilares desplegables), cédula SEP y reseñas comunitarias."),
    ("professor_compare", "Comparar Profesores: permite elegir hasta 2 profesores del catálogo o perfiles para contrastar calidad, facilidad, claridad, justicia al evaluar, asistencia, evaluación esperada y cédula profesional SEP."),
    ("collections_history", "Pantalla Colecciones e Historial: organiza horarios guardados en carpetas (por defecto Favoritos), guarda presets de ajustes del generador y mantiene historial automático de búsquedas y horarios."),
    ("privacy_offline", "Privacidad y Offline en Cuadria: los datos públicos de horarios y los datos cifrados con AES-256-GCM se guardan localmente en bóveda del dispositivo (IndexedDB/Web Worker) para consultar horarios incluso sin conexión en el campus."),
    ("scoring_methodology", "Metodología de calificación en Cuadria: todas las métricas siguen la regla mayor = mejor. Calidad de profesor evalúa explicación, justicia al evaluar, apoyo y ambiente. Facilidad de la clase evalúa exámenes, tareas/proyectos y trabajo en clase (mayor = más fácil). Asistencia es informativa y no afecta la nota global ni la facilidad."),
    ("credits_creator", "Créditos de Cuadria: proyecto independiente hecho por Angel Joseph (@juxdeveloper). No tiene relación oficial, patrocinio ni afiliación con la UNAM. Apoyos en Ko-fi y código en GitHub (juxdeveloper/cuadria)."),
]


def build_all_documents(conn: psycopg.Connection) -> list[RagDoc]:
    docs: list[RagDoc] = []
    with conn.cursor() as cur:
        # 1. Professor insights (compacted for fast embedding & crisp semantic signal)
        cur.execute("""
            SELECT
                i.id,
                i.full_name,
                COALESCE(i.real_score, pi.global_score) AS global_score,
                pi.professor_score,
                pi.difficulty_score,
                pi.source_reviews_count,
                pi.expected_evaluation,
                pi.advantages,
                pi.disadvantages,
                pi.explanation_clarity_score,
                pi.evaluation_fairness_score,
                pi.mandatory_attendance_score,
                (SELECT array_agg(DISTINCT inst.slug)
                   FROM official.offering_instructors oi
                   JOIN official.course_offerings co ON co.id = oi.offering_id
                   JOIN official.institutions inst ON inst.id = co.institution_id
                  WHERE oi.instructor_id = i.id) AS slugs,
                (SELECT min(inst.id)
                   FROM official.offering_instructors oi
                   JOIN official.course_offerings co ON co.id = oi.offering_id
                   JOIN official.institutions inst ON inst.id = co.institution_id
                  WHERE oi.instructor_id = i.id) AS primary_inst_id,
                (SELECT array_agg(DISTINCT s.name)
                   FROM official.offering_instructors oi
                   JOIN official.course_offerings co ON co.id = oi.offering_id
                   JOIN official.subjects s ON s.id = co.subject_id
                  WHERE oi.instructor_id = i.id) AS subj_names
            FROM official.instructors i
            JOIN ai.professor_insights pi
              ON pi.instructor_id = i.id AND pi.is_latest = TRUE
            ORDER BY i.id
        """)
        for row in cur.fetchall():
            (
                inst_pk, name, g_sc, p_sc, d_sc, rev_cnt, exp_eval,
                adv, dis, cla_sc, fair_sc, att_sc, slugs, primary_inst_id, subj_names
            ) = row
            slug_str = ",".join((slugs or [])[:3])
            subj_str = ", ".join((subj_names or [])[:4])
            scores = []
            if g_sc is not None: scores.append(f"G:{float(g_sc):.1f}")
            if p_sc is not None: scores.append(f"Cal:{float(p_sc):.1f}")
            if d_sc is not None: scores.append(f"Fac:{float(d_sc):.1f}")
            if cla_sc is not None: scores.append(f"Cla:{float(cla_sc):.1f}")
            if fair_sc is not None: scores.append(f"Just:{float(fair_sc):.1f}")
            if att_sc is not None: scores.append(f"Asi:{float(att_sc):.1f}")
            if rev_cnt: scores.append(f"{rev_cnt}r")

            parts = [f"Profesor: {name}"]
            if slug_str: parts.append(f"Facultad: {slug_str}")
            if subj_str: parts.append(f"Materias: {_trim(subj_str, 160)}")
            if scores: parts.append(" ".join(scores))
            if exp_eval: parts.append(f"Eval: {_trim(exp_eval, 200)}")
            if isinstance(adv, list) and adv:
                parts.append(f"Pros: {_trim('; '.join(str(x) for x in adv[:3]), 150)}")
            if isinstance(dis, list) and dis:
                parts.append(f"Contras: {_trim('; '.join(str(x) for x in dis[:3]), 150)}")

            content = " | ".join(parts)
            docs.append(
                RagDoc(
                    source_type="professor_insight",
                    source_id=str(inst_pk),
                    content=content,
                    content_hash=_hash(content),
                    tokens_est=estimate_tokens(content),
                    institution_id=primary_inst_id,
                    instructor_id=inst_pk,
                    metadata={"slugs": slugs or [], "global_score": float(g_sc) if g_sc is not None else None},
                )
            )

        # 2. Subject overviews
        cur.execute("""
            SELECT
                s.id, s.institution_id, inst.slug, s.subject_code, s.name, s.is_lab,
                (SELECT array_agg(DISTINCT op.semester_number ORDER BY op.semester_number)
                   FROM official.course_offerings co
                   JOIN official.offering_plans op ON op.offering_id = co.id
                  WHERE co.subject_id = s.id AND op.semester_number IS NOT NULL) AS sems,
                (SELECT array_agg(DISTINCT c.name)
                   FROM official.course_offerings co
                   JOIN official.offering_plans op ON op.offering_id = co.id
                   JOIN official.careers c ON c.id = op.career_id
                  WHERE co.subject_id = s.id) AS careers
            FROM official.subjects s
            JOIN official.institutions inst ON inst.id = s.institution_id
            ORDER BY s.id
        """)
        for sid, inst_id, slug, code, name, is_lab, sems, careers in cur.fetchall():
            parts = [f"Materia: {name} (Clave {code})", f"Facultad: {slug}"]
            if is_lab: parts.append("Tipo: Laboratorio")
            if sems: parts.append("Semestres: " + ",".join(str(x) for x in sems[:6]))
            if careers: parts.append("Carreras: " + _trim(", ".join(careers[:4]), 140))
            content = " | ".join(parts)
            docs.append(
                RagDoc(
                    source_type="subject_overview",
                    source_id=str(sid),
                    content=content,
                    content_hash=_hash(content),
                    tokens_est=estimate_tokens(content),
                    institution_id=inst_id,
                    subject_id=sid,
                    metadata={"slug": slug, "subject_code": code, "semesters": sems or []},
                )
            )

        # 3. Career / study plan guides
        cur.execute("""
            SELECT sp.id, sp.institution_id, inst.slug, sp.plan_code, sp.name, c.name
            FROM official.study_plans sp
            JOIN official.institutions inst ON inst.id = sp.institution_id
            LEFT JOIN official.careers c ON c.id = sp.career_id
            ORDER BY sp.id
        """)
        for pid, inst_id, slug, pcode, pname, cname in cur.fetchall():
            parts = [f"Plan de estudios: {pname or pcode} (Cód. {pcode})", f"Facultad: {slug}"]
            if cname: parts.append(f"Carrera: {cname}")
            content = " | ".join(parts)
            docs.append(
                RagDoc(
                    source_type="career_plan_guide",
                    source_id=str(pid),
                    content=content,
                    content_hash=_hash(content),
                    tokens_est=estimate_tokens(content),
                    institution_id=inst_id,
                    metadata={"slug": slug, "plan_code": pcode},
                )
            )

    # 4. Static Cuadria product manuals
    for manual_id, text in APP_MANUAL_DOCS:
        docs.append(
            RagDoc(
                source_type="app_manual",
                source_id=manual_id,
                content=text,
                content_hash=_hash(text),
                tokens_est=estimate_tokens(text),
                metadata={"manual_id": manual_id},
            )
        )

    return docs
