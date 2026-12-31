"""In-process Context Skills registry for Cuadrix (zero MCP overhead)."""

from aiserve.skills.registry import (
    ALL_SKILL_IDS,
    SkillSpec,
    get_skill,
    route_to_default_skill,
)

__all__ = ["ALL_SKILL_IDS", "SkillSpec", "get_skill", "route_to_default_skill"]
