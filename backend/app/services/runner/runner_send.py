"""What a send towards a runner can report."""

from enum import Enum


class RunnerSend(Enum):
    """What became of a message on its way to a runner."""

    #: The process that holds the runner's socket received it.
    SENT = "sent"
    #: It did not reach the runner: no live socket here, or nobody subscribed.
    #: Sending it again cannot deliver it twice.
    NOT_CONNECTED = "not_connected"
    #: The publish broke off. It may have gone out all the same.
    FAILED = "failed"
