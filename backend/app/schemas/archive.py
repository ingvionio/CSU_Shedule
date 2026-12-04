from pydantic import BaseModel, ConfigDict, StrictBool


class ArchiveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    archived: StrictBool
