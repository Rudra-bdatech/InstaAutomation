from types import SimpleNamespace as NS

from lib import media_placeholder, person_name, safe_phone


def test_media_placeholder_is_media_only_text():
    assert media_placeholder(NS(photo=object())) == "(Sent a photo on Telegram. Open Telegram to see it.)"
    assert media_placeholder(NS(voice=object(), document=object())).startswith("(Sent a voice message")
    assert media_placeholder(NS()) == ""


def test_person_name_and_phone():
    assert person_name(NS(first_name="Asha", last_name="Rao", username="ash")) == "Asha Rao"
    assert person_name(NS(first_name="", last_name=None, username="ash")) == "@ash"
    assert safe_phone("+91 98111-12222") == "919811112222"
    assert safe_phone("") == ""
