"""Small copies of the photos we store, for the little circles they are shown in."""

import re

# Only the plain link of an uploaded image: one that already has a size in it stays as it is.
_UPLOADED = re.compile(r"^(https://res\.cloudinary\.com/[^/]+/image/upload/)(v\d+/.+)$")
# Same shape, never enlarged, in the lightest format the browser can show.
SMALL = "c_limit,w_256,h_256,q_auto,f_auto/"
# The picture across the top of the chatbot's Home: wide enough for a sharp phone screen.
COVER = "c_limit,w_960,h_960,q_auto,f_auto/"


def small_photo(url: str) -> str:
    """A link to a copy at most 256px wide and high. Photos hosted elsewhere stay as they are.

    The saved link stays the original; frontend/src/smallPhoto.ts does the same in the app.
    """
    return _UPLOADED.sub(rf"\g<1>{SMALL}\g<2>", url)


def cover_photo(url: str) -> str:
    """The same for a wide picture: a copy at most 960px, in the lightest format."""
    return _UPLOADED.sub(rf"\g<1>{COVER}\g<2>", url)
