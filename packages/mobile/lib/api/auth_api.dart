import 'package:dio/dio.dart';

import '../models/user.dart';
import '../storage/secure_storage.dart';
import 'dio_client.dart';

class Captcha {
  const Captcha({required this.id, required this.image});

  final String id;

  /// A data URI: data:image/svg+xml;base64,...
  final String image;
}

class AuthApi {
  static Future<Captcha> captcha() async {
    final json = await DioClient.get('/auth/captcha');
    return Captcha(id: json['captcha_id'] as String, image: json['image'] as String);
  }

  static Future<User> login({
    required String username,
    required String password,
    required String captchaId,
    required String captchaAnswer,
  }) async {
    final json = await DioClient.post(
      '/auth/token',
      data: FormData.fromMap({
        'username': username,
        'password': password,
        'captcha_id': captchaId,
        'captcha_answer': captchaAnswer,
      }),
    );
    final user = User.fromJson(json['user'] as Map<String, dynamic>);
    // Every other account would only get "Access denied" on each screen.
    if (user.role != 'field_officer') throw const ApiException('This app is for field officers only');
    await SecureStorage.save(accessToken: json['access_token'] as String, refreshToken: json['refresh_token'] as String);
    return user;
  }

  static Future<User> me() async => User.fromJson(await DioClient.get('/auth/me'));

  static Future<void> logout() async {
    try {
      await DioClient.post('/auth/logout', data: {'refresh_token': await SecureStorage.readRefreshToken()});
    } on ApiException {
      // Offline or already ended: the phone still forgets the session below.
    }
    await SecureStorage.clear();
  }
}
