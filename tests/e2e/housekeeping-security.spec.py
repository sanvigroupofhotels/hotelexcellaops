"""Run with HEOS_TEST_SESSION_FILE pointing to an unassigned temporary HK session."""
import json
import os
import unittest
import requests


class HousekeepingSecurity(unittest.TestCase):
    def test_unassigned_housekeeper_sees_no_rooms_without_policy_recursion(self):
        with open(os.environ["HEOS_TEST_SESSION_FILE"], encoding="utf-8") as source:
            session = json.load(source)
        headers = {
            "apikey": os.environ["VITE_SUPABASE_PUBLISHABLE_KEY"],
            "Authorization": "Bearer " + session["access_token"],
        }
        response = requests.get(
            os.environ["VITE_SUPABASE_URL"] + "/rest/v1/rooms?select=id",
            headers=headers, timeout=30,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])


if __name__ == "__main__":
    unittest.main()