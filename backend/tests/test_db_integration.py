"""Integration tests against the live PostgreSQL 18 database.

Verifies idempotency (0 duplicate rows on re-run), quota delta snapshots,
MisProfesores fuzzy linking + multi-profile merging, and SEP Cédula linking.
Cleans up its synthetic test term/records afterward.
"""

from datetime import date, time

import pytest

from cuadria_scrapers.config import Settings
from cuadria_scrapers.db import Database
from cuadria_scrapers.models import (
    AvailabilityInput,
    CedulaInput,
    InstructorInput,
    MPProfessorInput,
    MPReviewInput,
    MPUniversityInput,
    OfferingInput,
    ScheduleBlockInput,
)
from cuadria_scrapers.normalize import compute_review_hash


@pytest.fixture(scope="module")
def db():
    settings = Settings.load()
    database = Database(settings.database_url)
    yield database
    database.close()


def test_idempotent_offering_upsert_and_quota_delta(db: Database):
    inst_id = db.get_institution_id("fingenieria")
    term_id = db.upsert_term(inst_id, "TEST-9999-1", raw_term_code="99991", is_current=False)
    run_id = db.start_run("school", "fingenieria", mode="test")

    offering = OfferingInput(
        subject_code="9999",
        subject_name="TEST SUBJECT",
        group_code="99",
        instructors=(InstructorInput(raw_name="DR. JUAN TEST PEREZ", role="professor"),),
        schedule_blocks=(
            ScheduleBlockInput(day_of_week=1, start_time=time(7, 0), end_time=time(9, 0), classroom="A101"),
            ScheduleBlockInput(day_of_week=3, start_time=time(7, 0), end_time=time(9, 0), classroom="A101"),
        ),
        availability=AvailabilityInput(total_seats=40, enrolled_seats=30, seats_left=10, is_live=True),
    )

    try:
        # First insert
        assert db.persist_offerings_batch(inst_id, term_id, run_id, [offering]) == 1
        # Exact re-insert -> must be idempotent (1 offering, 2 blocks, 1 quota snapshot)
        assert db.persist_offerings_batch(inst_id, term_id, run_id, [offering]) == 1

        with db.pool.connection() as conn:
            off_id = conn.execute(
                "SELECT id FROM official.course_offerings WHERE term_id = %s", (term_id,)
            ).fetchone()[0]
            blk_row = conn.execute(
                "SELECT count(*), min(day_mask), min(start_minute), min(end_minute) "
                "FROM official.schedule_blocks WHERE offering_id = %s",
                (off_id,),
            ).fetchone()
            snap_cnt_1 = conn.execute(
                "SELECT count(*) FROM official.quota_snapshots WHERE offering_id = %s", (off_id,)
            ).fetchone()[0]
            # Mon (1) + Wed (4) merge into 1 row with day_mask=5, 07:00=420, 09:00=540
            assert blk_row == (1, 5, 420, 540)
            assert snap_cnt_1 == 1

        # Quota changes from 10 -> 8: must record a 2nd snapshot
        changed = OfferingInput(
            subject_code="9999",
            subject_name="TEST SUBJECT",
            group_code="99",
            instructors=offering.instructors,
            schedule_blocks=offering.schedule_blocks,
            availability=AvailabilityInput(total_seats=40, enrolled_seats=32, seats_left=8, is_live=True),
        )
        db.persist_offerings_batch(inst_id, term_id, run_id, [changed])
        with db.pool.connection() as conn:
            snap_cnt_2 = conn.execute(
                "SELECT count(*) FROM official.quota_snapshots WHERE offering_id = %s", (off_id,)
            ).fetchone()[0]
            assert snap_cnt_2 == 2
    finally:
        db.finish_run(run_id, "completed")
        with db.pool.connection() as conn:
            conn.execute("DELETE FROM official.academic_terms WHERE id = %s", (term_id,))
            conn.execute(
                "DELETE FROM official.subjects WHERE institution_id = %s AND subject_code = '9999'",
                (inst_id,),
            )
            conn.execute(
                "DELETE FROM official.instructors WHERE institution_id = %s AND normalized_name = 'JUAN TEST PEREZ'",
                (inst_id,),
            )
            conn.commit()


def test_mp_merge_and_cedula_link(db: Database):
    inst_id = db.get_institution_id("fingenieria")
    term_id = db.upsert_term(inst_id, "TEST-9999-2", raw_term_code="99992", is_current=False)
    run_id = db.start_run("school", "fingenieria", mode="test")

    off = OfferingInput(
        subject_code="9998",
        subject_name="TEST MERGE SUBJ",
        group_code="1",
        instructors=(InstructorInput(raw_name="ING. MARIA MERGE LOPEZ", role="professor"),),
    )

    try:
        db.persist_offerings_batch(inst_id, term_id, run_id, [off])
        with db.pool.connection() as conn:
            instructor_id = conn.execute(
                "SELECT id FROM official.instructors WHERE institution_id = %s AND normalized_name = 'MARIA MERGE LOPEZ'",
                (inst_id,),
            ).fetchone()[0]

        # Seed synthetic MP university + 2 duplicate profiles of the same professor
        db.upsert_mp_universities([
            MPUniversityInput(9999901, "Facultad-de-Ingenieria-UNAM", "Facultad de Ingeniería UNAM", "CDMX", "CDMX", 2, "https://www.misprofesores.com/escuelas/Facultad-de-Ingenieria-UNAM_9999901"),
        ])
        db.upsert_mp_professors(9999901, [
            MPProfessorInput(99999011, 9999901, "Maria", "Merge Lopez", "Maria Merge Lopez", "FI", "https://www.misprofesores.com/profesores/Maria-Merge-Lopez_99999011", slug="Maria-Merge-Lopez_99999011"),
            MPProfessorInput(99999012, 9999901, "María", "Merge López", "María Merge López", "FI", "https://www.misprofesores.com/profesores/Maria-Merge-Lopez_99999012", slug="Maria-Merge-Lopez_99999012"),
        ])
        db.upsert_mp_profile_and_reviews(
            99999011,
            slug="Maria-Merge-Lopez_99999011",
            canonical_url="https://www.misprofesores.com/profesores/Maria-Merge-Lopez_99999011",
            full_name="Maria Merge Lopez",
            global_score=8.0,
            recommendation_percentage=80.0,
            difficulty_level=4.0,
            tags={"Clara": 3},
            total_ratings=10,
            reviews=[
                MPReviewInput(
                    99999011,
                    compute_review_hash(date(2026, 1, 10), "Algebra", 8.0, 6.0, "Buena"),
                    8.0, 6.0, {"Clara": 1}, date(2026, 1, 10), "Buena", "Algebra", True, 9.0, "high",
                )
            ],
        )
        db.upsert_mp_profile_and_reviews(
            99999012,
            slug="Maria-Merge-Lopez_99999012",
            canonical_url="https://www.misprofesores.com/profesores/Maria-Merge-Lopez_99999012",
            full_name="María Merge López",
            global_score=10.0,
            recommendation_percentage=100.0,
            difficulty_level=2.0,
            tags={"Clara": 2, "Accesible": 1},
            total_ratings=10,
            reviews=[
                MPReviewInput(
                    99999012,
                    compute_review_hash(date(2026, 2, 10), "Calculo", 10.0, 8.0, "Excelente"),
                    10.0, 8.0, {"Accesible": 1}, date(2026, 2, 10), "Excelente", "Calculo", False, 10.0, "high",
                )
            ],
        )

        # Link both duplicate profiles to instructor_id and rebuild merged profile
        with db.pool.connection() as conn:
            conn.execute(
                """
                INSERT INTO linking.instructor_mp_profiles (instructor_id, mp_professor_id, match_score, match_method)
                VALUES (%s, 99999011, 1.0, 'exact'), (%s, 99999012, 1.0, 'exact')
                ON CONFLICT DO NOTHING
                """,
                (instructor_id, instructor_id),
            )
            conn.commit()

        db.rebuild_mp_merged_profiles()

        with db.pool.connection() as conn:
            merged = conn.execute(
                """
                SELECT source_slugs, global_score, recommendation_percentage, difficulty_level,
                       tags, total_ratings, reviews_count
                FROM augmented.mp_merged_profiles
                WHERE instructor_id = %s
                """,
                (instructor_id,),
            ).fetchone()
            assert merged is not None
            assert len(merged[0]) == 2
            assert float(merged[1]) == 9.0  # Weighted average of 8.0 (10) & 10.0 (10)
            assert float(merged[2]) == 90.0
            assert float(merged[3]) == 3.0
            assert merged[4] == {"Clara": 5, "Accesible": 1}
            assert merged[5] == 20
            assert merged[6] == 2

        # SEP Cedula link
        ced = CedulaInput(
            cedula_number="99999001",
            institution="UNIVERSIDAD NACIONAL AUTÓNOMA DE MÉXICO",
            raw_profession="LICENCIATURA EN INGENIERÍA EN COMPUTACIÓN",
            degree_level="LICENCIATURA",
            profession="INGENIERÍA EN COMPUTACIÓN",
            is_undergraduate=True,
            year_issued=2010,
            first_name="MARIA",
            primer_apellido="MERGE",
            segundo_apellido="LOPEZ",
            gender="FEMENINO",
            tipo="C1",
        )
        db.upsert_cedula_and_link(instructor_id, ced, is_primary=True, is_ambiguous=False)
        with db.pool.connection() as conn:
            row = conn.execute(
                """
                SELECT c.profession, c.year_issued, c.institution
                FROM linking.instructor_cedulas lc
                JOIN augmented.sep_cedulas c ON c.id = lc.cedula_id
                WHERE lc.instructor_id = %s AND lc.is_primary = true
                """,
                (instructor_id,),
            ).fetchone()
            assert row == ("INGENIERÍA EN COMPUTACIÓN", 2010, "UNIVERSIDAD NACIONAL AUTÓNOMA DE MÉXICO")
    finally:
        db.finish_run(run_id, "completed")
        with db.pool.connection() as conn:
            conn.execute("DELETE FROM augmented.mp_universities WHERE mp_university_id = 9999901")
            conn.execute("DELETE FROM augmented.sep_cedulas WHERE cedula_number = '99999001'")
            conn.execute("DELETE FROM official.academic_terms WHERE id = %s", (term_id,))
            conn.execute(
                "DELETE FROM official.subjects WHERE institution_id = %s AND subject_code = '9998'",
                (inst_id,),
            )
            conn.execute(
                "DELETE FROM official.instructors WHERE institution_id = %s AND normalized_name = 'MARIA MERGE LOPEZ'",
                (inst_id,),
            )
            conn.commit()
