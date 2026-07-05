using System.Net.Http;
using System.Threading.Tasks;

namespace MiniClient.Services
{
    public class UserApiClient
    {
        private readonly HttpClient _http = new HttpClient();

        public async Task<string> FetchUser(int id)
        {
            var response = await _http.GetAsync($"api/users/{id}");
            return await response.Content.ReadAsStringAsync();
        }

        public async Task<string> RegisterUser(string json)
        {
            var response = await _http.PostAsync("api/users", new StringContent(json));
            return await response.Content.ReadAsStringAsync();
        }
    }

    public class SyncService
    {
        private readonly UserApiClient _client = new UserApiClient();

        public async Task SyncAll()
        {
            for (var i = 0; i < 10; i++)
            {
                await _client.FetchUser(i);
            }
        }
    }
}
