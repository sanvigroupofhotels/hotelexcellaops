"""Live security regression using a temporary Sunrise Front Office session.

Provision a temporary fo_staff account assigned to hotel-the-sunrise-inn, then run:
HEOS_TEST_SESSION_FILE=<session-file> python3 tests/e2e/property-security.spec.py
Never run with a real staff account: the reassignment test attempts a blocked write.
"""
import json
import os
import unittest
import requests


class PropertySecurity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.environ["HEOS_TEST_SESSION_FILE"], encoding="utf-8") as source:
            session = json.load(source)
        cls.user_id = session["user_id"]
        cls.base = os.environ["VITE_SUPABASE_URL"] + "/rest/v1/"
        cls.headers = {
            "apikey": os.environ["VITE_SUPABASE_PUBLISHABLE_KEY"],
            "Authorization": "Bearer " + session["access_token"],
        }

    def read(self, path):
        response = requests.get(self.base + path, headers=self.headers, timeout=30)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def test_front_office_reads_all_15_assigned_sunrise_rooms(self):
        rows = self.read("rooms?select=property_id&property_id=eq.hotel-the-sunrise-inn")
        self.assertEqual(len(rows), 15)
        self.assertTrue(all(row["property_id"] == "hotel-the-sunrise-inn" for row in rows))

    def test_front_office_cannot_read_excella_rooms_or_bookings(self):
        for table in ("rooms", "bookings"):
            with self.subTest(table=table):
                self.assertEqual(self.read(table + "?select=id&property_id=eq.hotel-excella"), [])

    def test_staff_cannot_reassign_own_hotel(self):
        response = requests.patch(
            self.base + "profiles?id=eq." + self.user_id,
            headers=self.headers,
            json={"assigned_property_id": "hotel-excella"},
            timeout=30,
        )
        self.assertGreaterEqual(response.status_code, 400)
        profile = self.read("profiles?select=assigned_property_id&id=eq." + self.user_id)
        self.assertEqual(len(profile), 1)
        self.assertEqual(profile[0]["assigned_property_id"], "hotel-the-sunrise-inn")


if __name__ == "__main__":
    unittest.main()