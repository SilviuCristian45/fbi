using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Authorization;

using FbiApi.Models; // Asigură-te că faci using la DTO
using FbiApi.Services;
using FbiApi.Utils;

namespace FbiApi.Controllers;

[ApiController]
[Route("api/[controller]")]
public class AuthController : ControllerBase
{
    private readonly IConfiguration _configuration;
    private readonly HttpClient _httpClient;

    private readonly IAuthService _authService;

    public AuthController(IConfiguration configuration, IAuthService authService)
    {
         _configuration = configuration;
        // 2. Dacă suntem în Development, ignorăm erorile de certificat SSL
        _httpClient = new HttpClient(); // Simplificare pt moment
        _authService = authService;
    }

    [HttpPost("login")]
    public async Task<ActionResult<ApiResponse<LoginResponse>>> Login([FromBody] LoginRequest request)
    {
        var result = await _authService.LoginAsync(request);
        if (result.Type == Utils.ResponseType.Error)
        {
            return BadRequest(ApiResponse<string>.Error("Logare esuata, posibil credentiale gresite"));
        }
       return Ok(result);
    }

    [HttpPost("register")]
    [Authorize(Roles = nameof(Role.ADMIN))]
    public async Task<ActionResult<ApiResponse<string>>> Register([FromBody] RegisterRequest request) {
        var result = await _authService.RegisterAsync(request);
        if (!result.Success) {
            return BadRequest( ApiResponse<string>.Error(result.ErrorMessage ?? ""));
        }
        return Ok(ApiResponse<string>.Success(result.Data ?? ""));
    }

    [HttpGet("users")]
    [Authorize(Roles = nameof(Role.ADMIN))]
    public async Task<ActionResult<ApiResponse<PaginatedResponse<UserResponse>>>> GetAllUsers([FromQuery] PaginatedQueryDto paginatedQueryDto) {
        var users = await _authService.GetAllUsers(paginatedQueryDto);
        return Ok(users);
    }
}