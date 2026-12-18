class HelperError(Exception):
    """An error whose message is safe to show to the user."""

    def __init__(self, message: str, code: str = "failed", data: object = None):
        super().__init__(message)
        self.message = message
        self.code = code
        self.data = data
