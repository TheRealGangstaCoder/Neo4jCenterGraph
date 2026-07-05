using Microsoft.AspNetCore.Mvc;

namespace MiniApi.Controllers
{
    [ApiController]
    [Route("api/users")]
    public class UsersController : ControllerBase
    {
        private readonly UserStore _store = new UserStore();

        [HttpGet("api/users/{id}")]
        public User GetUser(int id)
        {
            return _store.Find(id);
        }

        [HttpPost("api/users")]
        public User CreateUser(User user)
        {
            return _store.Add(user);
        }
    }

    public class UserStore
    {
        public User Find(int id)
        {
            return new User { Id = id, Name = "user-" + id };
        }

        public User Add(User user)
        {
            Validate(user);
            return user;
        }

        private void Validate(User user)
        {
            if (string.IsNullOrEmpty(user.Name)) throw new System.ArgumentException("name");
        }
    }

    public class User
    {
        public int Id { get; set; }
        public string Name { get; set; }
    }
}
