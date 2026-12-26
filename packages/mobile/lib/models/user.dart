import 'district.dart';

class User {
  const User({
    required this.id,
    required this.username,
    required this.email,
    required this.fullName,
    required this.role,
    required this.districts,
  });

  final String id;
  final String username;
  final String email;
  final String? fullName;
  final String role;

  /// Sent by /auth/me, not by /auth/token.
  final List<District> districts;

  factory User.fromJson(Map<String, dynamic> json) => User(
        id: '${json['id']}',
        username: json['username'] as String,
        email: json['email'] as String? ?? '',
        fullName: json['full_name'] as String?,
        role: json['role'] as String,
        districts: [for (final d in json['districts'] as List? ?? const []) District.fromJson(d as Map<String, dynamic>)],
      );
}
