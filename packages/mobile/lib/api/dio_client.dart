import 'package:dio/dio.dart';

import '../storage/secure_storage.dart';

class ApiConfig {
  static const String baseUrl = String.fromEnvironment(
    'API_BASE_URL',
    defaultValue: 'http://10.0.2.2:8000/api/v1',
  );
}

/// A failed call, with a message that can be shown to the officer.
class ApiException implements Exception {
  const ApiException(this.message, [this.status]);

  final String message;
  final int? status;

  factory ApiException.from(DioException e) {
    final status = e.response?.statusCode;
    if (status == null) return const ApiException('No internet connection');
    final detail = _detail(e.response?.data);
    if (status >= 500) return ApiException('Server error', status);
    return switch (status) {
      403 => ApiException(detail == null ? 'Access denied' : 'Access denied: $detail', status),
      404 => ApiException('Not found', status),
      413 => ApiException('The photo is too large for the server', status),
      429 => ApiException('Too many attempts. Wait a minute and try again.', status),
      _ => ApiException(detail ?? 'The request was not accepted', status),
    };
  }

  /// FastAPI sends either a sentence or a list of field errors.
  static String? _detail(Object? body) {
    final detail = body is Map ? body['detail'] : null;
    if (detail is String) return detail;
    if (detail is List && detail.isNotEmpty && detail.first is Map) {
      return '${detail.first['msg']}'.replaceFirst('Value error, ', '');
    }
    return null;
  }

  @override
  String toString() => message;
}

/// The text for any caught error.
String errorMessage(Object error) => error is ApiException ? error.message : 'Something went wrong. Please try again.';

/// Dio with the base URL, the JWT on every request, and one way of failing.
class DioClient {
  DioClient._();

  static final _dio = Dio(BaseOptions(
    baseUrl: ApiConfig.baseUrl,
    connectTimeout: const Duration(seconds: 15),
    sendTimeout: const Duration(minutes: 2),
    receiveTimeout: const Duration(seconds: 60),
  ))
    ..interceptors.add(InterceptorsWrapper(onRequest: (options, handler) async {
      final token = await SecureStorage.readToken();
      if (token != null) options.headers['Authorization'] = 'Bearer $token';
      handler.next(options);
    }));

  /// Set by main.dart: goes back to the login screen.
  static void Function()? onUnauthorized;

  static Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query}) =>
      _run(() => _dio.get<Map<String, dynamic>>(path, queryParameters: query));

  static Future<Map<String, dynamic>> post(String path, {Object? data}) =>
      _run(() => _dio.post<Map<String, dynamic>>(path, data: data));

  static Future<Map<String, dynamic>> _run(Future<Response<Map<String, dynamic>>> Function() request) async {
    try {
      return (await request()).data ?? const {};
    } on DioException catch (e) {
      // A 401 while signing in means a wrong password, not an ended session.
      if (e.response?.statusCode == 401 && e.requestOptions.path != '/auth/token') {
        await SecureStorage.clear();
        onUnauthorized?.call();
        throw const ApiException('Your session has ended. Please log in again.', 401);
      }
      throw ApiException.from(e);
    }
  }
}
