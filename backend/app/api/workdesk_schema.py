"""Public response types for local batch storage, product cards, and image utilities."""
from typing import Generic, Literal, TypeVar

from app.services.product_card import Profile, Suggestions
from app.services.toolbox import TOOLS, Toolset
from app.services.workdesk import Draft, Media, RecordKey, SourceKey, Strict

T = TypeVar("T")
ToolStatus = Literal["queued", "running", "succeeded", "failed", "cancelled", "partial", "interrupted"]


class ApiProblem(Strict):
    code: str
    message: str


class ProblemResponse(Strict):
    error: ApiProblem


class Items(Strict, Generic[T]):
    items: list[T]


class Header(Strict):
    id: RecordKey
    updated: str
    revision: int


class Record(Header, Generic[T]):
    data: T


class DraftSummary(Header):
    name: str
    count: int
    suite: str


class Removed(Strict):
    removed: bool


class Stopping(Strict):
    stopping: bool


class VisualQuote(Strict):
    available: bool
    model: str
    estimate: float


class Measurements(Strict):
    method: Literal["whole", "solid", "alpha"]
    palette: list[str]
    frame: list[float]
    tone: str
    scene: str
    style: str


class Analysis(Strict):
    status: Literal["queued", "running", "succeeded", "failed", "interrupted"]
    key: SourceKey
    model: str
    error: str
    profile: Suggestions | None = None
    cost: float | None = None


class CardDetail(Strict):
    media: Media
    revision: int
    profile: Profile | None
    observed: Measurements
    analysis: Record[Analysis] | None
    quote: VisualQuote


class CardSaved(Record[Profile]):
    id: SourceKey


class Target(Strict):
    index: int
    source: int
    width: int
    height: int
    name: str
    ext: Literal["jpg", "png", "webp"]


class Rendered(Target):
    size: int | None = None
    error: str | None = None


class PreviewResult(Strict):
    files: list[Target]
    preview: str
    index: int


class ToolResult(Strict):
    plan: Toolset
    status: ToolStatus
    done: int
    files: list[Rendered]
    error: str


class RecentResult(Strict):
    id: RecordKey
    updated: str
    name: str
    tool: TOOLS
    status: ToolStatus
    done: int
    count: int


DraftResult = Record[Draft]
AnalysisResult = Record[Analysis]
JobResult = Record[ToolResult]
