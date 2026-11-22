"""Model and dataset tests: deterministic training, held-out quality bar, artifact size, no personal data."""
import re

from ml.dataset import PROFILE_KEYS, build_dataset, fixture_samples
from ml.model import MODEL_PATH
from train import train

MIN_KEY_ACCURACY = 0.85
MIN_CLASS_ACCURACY = 0.88
MIN_MACRO_F1 = 0.80


def test_fixtures_are_extracted():
    samples = fixture_samples()
    assert len(samples) >= 200
    keys = {s.key for s in samples}
    assert {"email", "phone", "firstName", "lastName", "country", "degree", "school", "currentEmployer"} <= keys


def test_dataset_covers_every_label_and_holds_no_personal_data():
    data = build_dataset()
    assert set(PROFILE_KEYS) <= {s.key for s in data}
    assert {"secret", "sensitive", "eeo", "declaration", "marketing", "normal"} == {s.qclass for s in data}
    for s in data:
        assert not re.search(r"[\w.+-]+@[\w-]+\.\w+|\+?\d[\d\s().-]{7,}\d|https?://", s.text), s.text


def test_training_is_deterministic_and_meets_the_bar():
    _, first = train(save=False, verbose=False)
    _, second = train(save=False, verbose=False)
    assert first == second
    assert first["key"]["accuracy"] >= MIN_KEY_ACCURACY and first["class"]["accuracy"] >= MIN_CLASS_ACCURACY
    assert first["key"]["macro_f1"] >= MIN_MACRO_F1 and first["class"]["macro_f1"] >= MIN_MACRO_F1


def test_artifact_is_small_and_predicts(model):
    assert MODEL_PATH.stat().st_size < 2 * 1024 * 1024
    keys = model.predict_keys(["Surname", "LinkedIn URL", "Why do you want to work here?"])
    assert [k.key for k in keys] == ["lastName", "linkedin", None]
    classes = model.predict_classes(["Passport number", "Veteran status", "I agree to the terms and conditions", "Sign me up for job alerts"],
                                    ["text", "select", "checkbox", "checkbox"])
    assert [c.qclass for c in classes] == ["secret", "eeo", "declaration", "marketing"]


def test_rules_are_a_safety_floor(model):
    # Even if the model scored it as normal, the rule port keeps a CVV question secret.
    [c] = model.predict_classes(["Card CVV please"])
    assert c.qclass == "secret"
