import tempfile
import unittest
from pathlib import Path

from quant_stuff import Store


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "test.db")

    def tearDown(self):
        self.tmp.cleanup()

    def portfolio(self):
        return self.store.create_portfolio("Test", "USD")["id"]

    def test_instrument_needs_unambiguous_identity_and_is_idempotent(self):
        payload = {"kind": "crypto_spot", "symbol": "btc", "network": "bitcoin", "asset": "BTC", "currency": "USD"}
        with self.assertRaises(ValueError):
            self.store.create_instrument({"kind": "crypto_spot", "symbol": "BTC", "currency": "USD"})
        first = self.store.create_instrument(payload)
        second = self.store.create_instrument(payload)
        self.assertEqual(first["id"], second["id"])

    def test_unknown_availability_never_visible_as_of(self):
        instrument = self.store.create_instrument({"kind":"crypto_spot","symbol":"BTC","network":"bitcoin","asset":"BTC","currency":"USD"})
        base = {"instrument_id": instrument["id"], "value":"100", "unit":"USD/BTC", "effective_at":"2024-01-01T00:00:00Z", "source":"manual", "rights":"user-entered", "source_version":"1"}
        self.store.add_observation(base)
        visible = self.store.observations_as_of(instrument["id"], "2024-01-02T00:00:00Z")
        self.assertEqual(visible, [])
        base["available_at"] = "2024-01-03T00:00:00Z"
        self.store.add_observation(base)
        self.assertEqual(len(self.store.observations_as_of(instrument["id"], "2024-01-02T00:00:00Z")), 0)
        self.assertEqual(len(self.store.observations_as_of(instrument["id"], "2024-01-04T00:00:00Z")), 1)

    def test_external_flow_idempotency_and_conflict(self):
        portfolio = self.portfolio()
        args = (portfolio, "deposit-1", "2000.00", "USD", "2024-01-02T00:00:00Z", "contribution")
        first = self.store.record_external_flow(*args)
        second = self.store.record_external_flow(*args)
        self.assertEqual(first["id"], second["id"])
        with self.assertRaises(ValueError):
            self.store.record_external_flow(portfolio, "deposit-1", "3000", "USD", "2024-01-02T00:00:00Z", "contribution")

    def test_profit_control_removes_external_capital(self):
        portfolio = self.portfolio()
        start = self.store.record_valuation(portfolio, "10000", "USD", "2024-01-01T00:00:00Z", "complete", [])
        self.store.record_external_flow(portfolio, "deposit", "2000", "USD", "2024-02-01T00:00:00Z", "contribution")
        end = self.store.record_valuation(portfolio, "13400", "USD", "2024-03-01T00:00:00Z", "complete", [])
        result = self.store.profit_control(portfolio, start["id"], end["id"])
        self.assertEqual(result["value"], "1400")
        self.assertEqual(result["status"], "exact_arithmetic_control")

    def test_incomplete_valuation_is_not_profit(self):
        portfolio = self.portfolio()
        start = self.store.record_valuation(portfolio, None, "USD", "2024-01-01T00:00:00Z", "unavailable", [])
        end = self.store.record_valuation(portfolio, "5", "USD", "2024-03-01T00:00:00Z", "complete", [])
        self.assertIsNone(self.store.profit_control(portfolio, start["id"], end["id"])["value"])


if __name__ == "__main__":
    unittest.main()
